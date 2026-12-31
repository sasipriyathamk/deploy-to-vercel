import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { countProviderCalls, recordProviderCall } from "@/lib/db/repo";
import { metricsFromInfo, metricsFromRank, snapshot, type GmgnSnapshot } from "@/lib/gmgn/scores";
import { prospectiveRevision, preLockConfidence } from "@/lib/buyer-quality/prospective";
import { MAX_MCAP_USD, exceedsMaxMcap } from "@/lib/market-bands";

/**
 * GMGN smart pulling, run inside the poll cron's drain lease (one queue, never concurrent).
 * - One bulk list pull (/v1/market/rank, 100 rows) at most every LIST_EVERY_MS.
 * - Per-token /v1/token/info only for confidence >= 70 or a volume spike, cached 10 min.
 * - Hard hourly cap; on 429 pause until GMGN's reset time.
 * Never throws: with no key or any GMGN failure, Keel behaves exactly as before.
 */

const HOST = "https://openapi.gmgn.ai";
const LIST_EVERY_MS = 50_000;
const ENRICH_PER_RUN = 6;
export const HOURLY_CAP = 140;
const GAP_MS = 1_100;
const HISTORY_EVERY_MIN = 5;
const ENRICH_TTL_MIN = 10;
/** Watch refresh: locked / in-band Intel tokens keep a fresh score even after they drop off GMGN's rank list. Tokens under 24h stay on the 15/30 min cadence; still-watching ones past 24h refresh every 45 min, after the newer ones, within WATCH_EXTRA_CAP. */
const WATCH_PER_RUN = 4;
const WATCH_GAP_MS = 2_000;
/** Extra hourly headroom only the watch refresh may use, so it never eats capture / wallet-scan / enrich budget. */
export const WATCH_EXTRA_CAP = 90;
const WATCH_YOUNG_MIN = 15; // first 6h after lock/entry
const WATCH_OLD_MIN = 30; // 6h-24h (60 min once MC is under $5K)
const WATCH_STALE_MIN = 45; // still watching, past 24h

/** Locked or in-band Intel tokens whose newest score row is older than their cadence. Under-24h first, then still-watching past 24h. Oldest-due first. */
export async function watchDue(db: AppDb, limit: number): Promise<{ mint: string; mint_revoked: boolean | null; freeze_revoked: boolean | null }[]> {
  if (limit <= 0) return [];
  return asRows(await db.execute(sql`
    WITH w AS (
      SELECT mint, MIN(t) AS since FROM (
        SELECT l.mint, l.locked_at AS t
        FROM conf80_locks l
        JOIN tokens tok ON tok.mint = l.mint
        WHERE l.locked_at > now() - interval '24 hours' OR tok.status = 'watching'
        UNION ALL
        SELECT e.mint, e.entry_at
        FROM intel_entries e
        JOIN tokens tok ON tok.mint = e.mint
        WHERE e.excluded_at IS NULL AND COALESCE(e.entry_mcap_usd, 0) <= ${MAX_MCAP_USD}::float8
          AND (e.entry_at > now() - interval '24 hours' OR tok.status = 'watching')
      ) x GROUP BY mint
    ), s AS (
      SELECT w.mint, w.since, t.last_mcap_usd, t.mint_revoked, t.freeze_revoked, t.gmgn_at, t.status,
        (SELECT MAX(h.observed_at) FROM token_score_history h WHERE h.mint = w.mint) AS last_obs
      FROM w JOIN tokens t ON t.mint = w.mint
      WHERE (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${MAX_MCAP_USD})
        AND (w.since > now() - interval '24 hours' OR t.status = 'watching')
    )
    SELECT mint, mint_revoked, freeze_revoked FROM s
    WHERE (last_obs IS NULL OR last_obs < now() - (CASE
        WHEN since > now() - interval '6 hours' THEN ${WATCH_YOUNG_MIN}::int
        WHEN since > now() - interval '24 hours' AND COALESCE(last_mcap_usd, 0) < 5000 THEN 60
        WHEN since > now() - interval '24 hours' THEN ${WATCH_OLD_MIN}::int
        ELSE ${WATCH_STALE_MIN}::int
      END) * interval '1 minute' + interval '1 minute')
      AND (gmgn_at IS NULL OR gmgn_at < now() - interval '8 minutes')
    ORDER BY (since > now() - interval '24 hours') DESC, (since > now() - interval '6 hours') DESC, last_obs ASC NULLS FIRST, since DESC
    LIMIT ${limit}`));
}

export class GmgnError extends Error {
  constructor(message: string, readonly status: number, readonly resetAt: number | null = null) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getState(db: AppDb, key: string): Promise<string | null> {
  const rows = asRows<{ v: string | null }>(await db.execute(sql`SELECT v FROM gmgn_state WHERE k = ${key}`));
  return rows[0]?.v ?? null;
}

export async function setState(db: AppDb, key: string, value: string): Promise<void> {
  await db.execute(sql`INSERT INTO gmgn_state (k, v, updated_at) VALUES (${key}, ${value}, now())
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()`);
}

export async function gmgnGet(db: AppDb, key: string, path: string, query: Record<string, string>): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({ ...query, timestamp: String(Math.floor(Date.now() / 1000)), client_id: crypto.randomUUID() });
  let status = 0;
  try {
    const res = await fetch(`${HOST}${path}?${params}`, {
      headers: { "X-APIKEY": key },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    status = res.status;
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 429) {
      const fromBody = Number(body.reset_at);
      const fromHeader = Number(res.headers.get("x-ratelimit-reset"));
      const retryAfter = Number(res.headers.get("retry-after"));
      const resetAt = Number.isFinite(fromBody) && fromBody > 0
        ? fromBody * 1000
        : Number.isFinite(fromHeader) && fromHeader > 0
          ? fromHeader * 1000
          : Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000);
      throw new GmgnError("rate limited", 429, resetAt);
    }
    if (!res.ok || (body.code != null && body.code !== 0)) throw new GmgnError(`gmgn ${res.status}`, res.status);
    const outer = body.data as Record<string, unknown> | undefined;
    if (outer && typeof outer === "object" && "code" in outer && outer.code !== 0) throw new GmgnError(`gmgn code ${String(outer.code)}`, res.status);
    const inner = outer && typeof outer === "object" && outer.data && typeof outer.data === "object" ? outer.data : outer;
    return (inner ?? {}) as Record<string, unknown>;
  } finally {
    await recordProviderCall(db, "gmgn", status).catch(() => undefined);
  }
}

type Write = { mint: string; snap: GmgnSnapshot; history: boolean; quoteReceivedAt?: number };

async function persist(db: AppDb, writes: Write[]): Promise<number> {
  if (writes.length === 0) return 0;
  const at = Date.now();
  const latest = JSON.stringify(writes.map((w) => ({ mint: w.mint, g: { ...w.snap, at, ...(w.quoteReceivedAt!=null?{quoteMint:w.mint,quoteReceivedAt:w.quoteReceivedAt}:{}) } })));
  await db.execute(sql`UPDATE tokens t SET gmgn = v.g, gmgn_at = now()
    FROM jsonb_to_recordset(${latest}::jsonb) AS v(mint text, g jsonb)
    WHERE t.mint = v.mint`);
  const hist = writes.filter((w) => w.history).map(({ mint, snap: s }) => ({
    mint,
    source: s.src,
    safety: s.safety,
    momentum: s.momentum,
    flow: s.flow,
    price_usd: s.priceUsd,
    mcap_usd: s.mcapUsd,
    liq_usd: s.liqUsd,
    holder_count: s.holderCount == null ? null : Math.round(s.holderCount),
    bundler_rate: s.bundlerRate,
    insider_rate: s.insiderRate,
    dev_hold_rate: s.devHoldRate,
    top10_rate: s.top10Rate,
    rug_ratio: s.rugRatio,
    smart_degen_count: s.smartDegen == null ? null : Math.round(s.smartDegen),
    renowned_count: s.renowned == null ? null : Math.round(s.renowned),
    change_5m: s.change5m,
    change_1h: s.change1h,
    buy_pressure: s.buyPressure,
    vol_mcap: s.volMcap,
    metrics: s,
  }));
  if (hist.length) {
    const capture = process.env.VERCEL_ENV === "production";
    const inserted = await db.execute(sql`INSERT INTO token_score_history (
        mint, source, confidence, safety, momentum, flow, price_usd, mcap_usd, liq_usd, holder_count,
        bundler_rate, insider_rate, dev_hold_rate, top10_rate, rug_ratio, smart_degen_count, renowned_count,
        change_5m, change_1h, buy_pressure, vol_mcap, metrics)
      SELECT h.mint, h.source, t.confidence, h.safety, h.momentum, h.flow, h.price_usd, h.mcap_usd, h.liq_usd, h.holder_count,
        h.bundler_rate, h.insider_rate, h.dev_hold_rate, h.top10_rate, h.rug_ratio, h.smart_degen_count, h.renowned_count,
        h.change_5m, h.change_1h, h.buy_pressure, h.vol_mcap, h.metrics
      FROM jsonb_to_recordset(${JSON.stringify(hist)}::jsonb) AS h(
        mint text, source text, safety int, momentum int, flow int, price_usd float8, mcap_usd float8, liq_usd float8,
        holder_count int, bundler_rate float8, insider_rate float8, dev_hold_rate float8, top10_rate float8, rug_ratio float8,
        smart_degen_count int, renowned_count int, change_5m float8, change_1h float8, buy_pressure float8, vol_mcap float8, metrics jsonb)
      JOIN tokens t ON t.mint = h.mint ${capture ? sql`RETURNING id` : sql.empty()}`);
    if (capture) {
      try {
        const { journal } = await import("../buyer-quality/worker");
        await journal(db, asRows<{id:string}>(inserted).map(r=>String(r.id)));
      } catch { console.error("Buyer Quality journal failed"); }
    }
  }
  return hist.length;
}

/** One watch batch. A token GMGN rejects backs off via gmgn_at (8 min); a 429 propagates so the caller pauses all GMGN. */
async function watchPass(db: AppDb, key: string, deadline: number, slots: number, gapFirst: boolean) {
  const out = { calls: 0, history: 0, watched: 0 };
  if (slots <= 0) return out;
  for (const row of await watchDue(db, slots)) {
    if (deadline - Date.now() < 9_000) break;
    if (out.calls > 0 || gapFirst) await sleep(WATCH_GAP_MS);
    out.calls += 1;
    let info: Record<string, unknown>;
    try {
      info = await gmgnGet(db, key, "/v1/token/info", { chain: "sol", address: row.mint });
    } catch (error) {
      if (error instanceof GmgnError && error.status === 429) throw error;
      await db.execute(sql`UPDATE tokens SET gmgn_at = now() WHERE mint = ${row.mint}`);
      continue;
    }
    const quoteReceivedAt=info.address===row.mint?Date.now():undefined;
    const snap = snapshot(metricsFromInfo(info, { mintRevoked: row.mint_revoked, freezeRevoked: row.freeze_revoked }));
    out.history += await persist(db, [{ mint: row.mint, snap: { ...snap, src: "watch" }, history: true, quoteReceivedAt }]);
    out.watched += 1;
  }
  return out;
}

/** Watch refresh alone, for the recheck / gains crons (same drain lease as poll, so never concurrent). Never throws. */
export async function runGmgnWatch(db: AppDb, deadline: number): Promise<{ calls: number; watched: number; note?: string }> {
  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) return { calls: 0, watched: 0, note: "no key" };
  try {
    const pausedUntil = Number(await getState(db, "paused_until"));
    if (Number.isFinite(pausedUntil) && pausedUntil > Date.now()) return { calls: 0, watched: 0, note: "paused (429)" };
    const room = HOURLY_CAP + WATCH_EXTRA_CAP - (await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000)));
    const w = await watchPass(db, key, deadline, Math.min(WATCH_PER_RUN, room), false);
    return { calls: w.calls, watched: w.watched };
  } catch (error) {
    if (error instanceof GmgnError && error.status === 429 && error.resetAt) {
      await setState(db, "paused_until", String(Math.max(error.resetAt, Date.now() + 5_000))).catch(() => undefined);
      return { calls: 0, watched: 0, note: "429, paused" };
    }
    return { calls: 0, watched: 0, note: "watch failed" };
  }
}

export type GmgnStepResult = { calls: number; listed: number; enriched: number; history: number; watched?: number; note?: string };

export async function runGmgnStep(db: AppDb, deadline: number): Promise<GmgnStepResult> {
  const result: GmgnStepResult = { calls: 0, listed: 0, enriched: 0, history: 0 };
  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) return { ...result, note: "no key" };
  const timeLeft = () => deadline - Date.now();
  try {
    const pausedUntil = Number(await getState(db, "paused_until"));
    if (Number.isFinite(pausedUntil) && pausedUntil > Date.now()) return { ...result, note: "paused (429)" };
    let budget = HOURLY_CAP - (await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000)));
    if (budget + WATCH_EXTRA_CAP <= 0) return { ...result, note: "hourly cap" };

    // 1) Bulk list pull.
    const lastList = Number(await getState(db, "last_list_at"));
    if (budget > 0 && timeLeft() > 12_000 && (!Number.isFinite(lastList) || Date.now() - lastList >= LIST_EVERY_MS)) {
      await setState(db, "last_list_at", String(Date.now()));
      result.calls += 1;
      budget -= 1;
      const data = await gmgnGet(db, key, "/v1/market/rank", { chain: "sol", interval: "1h", order_by: "volume", direction: "desc", limit: "100" });
      const quoteReceivedAt=Date.now();
      const rows = Array.isArray(data.rank) ? (data.rank as Record<string, unknown>[]) : [];
      const byMint = new Map<string, Record<string, unknown>>();
      for (const row of rows) if (typeof row.address === "string") byMint.set(row.address, row);
      if (byMint.size) {
        const mints = JSON.stringify([...byMint.keys()]);
        const known = asRows<{ mint: string; stale: boolean }>(await db.execute(sql`
          -- gmgn_at refreshes on every list poll, including when no history is written.
          -- Use the last persisted rank sample so frequent polls cannot starve baselines.
          SELECT t.mint, NOT EXISTS (
            SELECT 1 FROM token_score_history h WHERE h.mint=t.mint AND h.source='rank'
              AND h.observed_at > now() - (${HISTORY_EVERY_MIN} * interval '1 minute')
          ) AS stale
          FROM tokens t WHERE t.mint IN (SELECT jsonb_array_elements_text(${mints}::jsonb))`));
        const writes = known.map((k) => ({ mint: k.mint, snap: snapshot(metricsFromRank(byMint.get(k.mint)!)), history: Boolean(k.stale), quoteReceivedAt })).filter((w) => !exceedsMaxMcap(w.snap.mcapUsd));
        result.listed = writes.length;
        result.history += await persist(db, writes);
      }
    }

    // Preserve the existing locked-token watch refresh priority.
    if (timeLeft() > 12_000) {
      const w = await watchPass(db, key, deadline, Math.min(WATCH_PER_RUN, budget + WATCH_EXTRA_CAP), result.calls > 0);
      result.calls += w.calls; result.history += w.history; result.watched = w.watched; budget -= w.calls;
    }
    // 2) Per-token enrich, only near the lock or on a volume spike. Locked / Intel tokens with gmgn_at older than 12h
    //    are serviced after first-lock candidates needing source-specific evidence. Then never-fetched,
    //    then the rest (ready-to-lock, new lock missing safety, highest conf, oldest gmgn_at).
    const slots = Math.min(ENRICH_PER_RUN, budget);
    if (slots > 0 && timeLeft() > 12_000) {
      const due = asRows<{ mint: string; mint_revoked: boolean | null; freeze_revoked: boolean | null; prelock:boolean }>(await db.execute(sql`
        SELECT t.mint, t.mint_revoked, t.freeze_revoked, (c.mint IS NULL AND t.confidence>=${preLockConfidence} AND ${process.env.VERCEL_ENV === 'production'} AND EXISTS (SELECT 1 FROM bq_cohorts bqc WHERE bqc.revision=${prospectiveRevision}) AND NOT EXISTS(SELECT 1 FROM conf80_lock_ledger lg WHERE lg.mint=t.mint)) AS prelock
        FROM tokens t
        LEFT JOIN conf80_locks c ON c.mint = t.mint
        WHERE t.status IN ('watching', 'candidate')
          AND (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${MAX_MCAP_USD})
          AND ((t.gmgn_at IS NULL OR t.gmgn_at < now() - (${ENRICH_TTL_MIN} * interval '1 minute'))
            OR (c.mint IS NULL AND t.confidence>=${preLockConfidence} AND ${process.env.VERCEL_ENV === 'production'} AND EXISTS (SELECT 1 FROM bq_cohorts bqc WHERE bqc.revision=${prospectiveRevision})
              AND NOT EXISTS (SELECT 1 FROM conf80_lock_ledger lg WHERE lg.mint=t.mint)
              AND NOT EXISTS (SELECT 1 FROM token_score_history h WHERE h.mint=t.mint AND h.source='info'
                AND h.observed_at>now()-interval '10 minutes')
              AND NOT EXISTS (SELECT 1 FROM gmgn_state gs WHERE gs.k='bq-prelock-attempt:'||t.mint
                AND gs.updated_at>now()-interval '10 minutes')))
          AND (t.confidence >= 70
               OR (COALESCE(t.last_vol_m5, 0) >= 3000 AND COALESCE(t.last_vol_m5, 0) * 12 >= 3 * GREATEST(COALESCE(t.last_vol_h1, 0), 1)))
        ORDER BY (c.mint IS NULL AND t.confidence>=${preLockConfidence} AND ${process.env.VERCEL_ENV === 'production'} AND EXISTS (SELECT 1 FROM bq_cohorts bqc WHERE bqc.revision=${prospectiveRevision}) AND NOT EXISTS (SELECT 1 FROM conf80_lock_ledger lg WHERE lg.mint=t.mint)
            AND NOT EXISTS (SELECT 1 FROM token_score_history h WHERE h.mint=t.mint AND h.source='info'
              AND h.observed_at>now()-interval '10 minutes')) DESC,
          ((c.mint IS NOT NULL OR EXISTS (SELECT 1 FROM intel_entries i WHERE i.mint = t.mint AND i.excluded_at IS NULL))
            AND t.gmgn_at IS NOT NULL AND t.gmgn_at < now() - interval '12 hours') DESC,
          CASE WHEN ((c.mint IS NOT NULL OR EXISTS (SELECT 1 FROM intel_entries i WHERE i.mint = t.mint AND i.excluded_at IS NULL))
            AND t.gmgn_at IS NOT NULL AND t.gmgn_at < now() - interval '12 hours') THEN t.gmgn_at END ASC NULLS LAST,
          (t.gmgn_at IS NULL) DESC,
          (c.mint IS NULL AND EXISTS (SELECT 1 FROM conf80_ready r WHERE r.mint = t.mint AND r.locked_at IS NULL AND r.passing)) DESC,
          (c.entry_safety IS NULL AND c.locked_at > now() - interval '30 minutes') DESC NULLS LAST,
          t.confidence DESC NULLS LAST, t.gmgn_at ASC NULLS FIRST
        LIMIT ${slots}`));
      for (const row of due) {
        if (timeLeft() < 10_000) break;
        if (result.calls > 0) await sleep(GAP_MS);
        result.calls += 1;
        if(row.prelock) await setState(db,"bq-prelock-attempt:"+row.mint,"attempt_started").catch(()=>undefined);
        let info: Record<string, unknown>;
        try {
          info = await gmgnGet(db, key, "/v1/token/info", { chain: "sol", address: row.mint });
        } catch (error) {
          if(row.prelock) {
            const reason=error instanceof Error && /timeout|abort/i.test(error.message)?"timeout":error instanceof GmgnError?"provider_error":"parse_failed";
            await setState(db,"bq-prelock-attempt:"+row.mint,reason).catch(()=>undefined);
            console.warn("[bq-v4] pre-lock info failed",{mint:row.mint,reason});
          }
          if (error instanceof GmgnError && error.status === 429) throw error;
          // Unknown to GMGN or a bad response: back off this token for one TTL instead of retrying every run.
          await db.execute(sql`UPDATE tokens SET gmgn_at = now() WHERE mint = ${row.mint}`);
          continue;
        }
        const quoteReceivedAt=info.address===row.mint?Date.now():undefined;
        const snap = snapshot(metricsFromInfo(info, { mintRevoked: row.mint_revoked, freezeRevoked: row.freeze_revoked }));
        result.history += await persist(db, [{ mint: row.mint, snap, history: true, quoteReceivedAt }]);
        result.enriched += 1;
        if(row.prelock) await setState(db,"bq-prelock-attempt:"+row.mint,Object.keys(info).length?"captured":"source_empty").catch(()=>undefined);
      }
    }
    return result;
  } catch (error) {
    if (error instanceof GmgnError && error.status === 429 && error.resetAt) {
      await setState(db, "paused_until", String(Math.max(error.resetAt, Date.now() + 5_000))).catch(() => undefined);
      return { ...result, note: "429, paused" };
    }
    console.warn(`[keel] gmgn step ${error instanceof Error ? (error.message + " " + String((error as { cause?: unknown }).cause ?? "")).slice(0, 240) : "error"}`);
    return { ...result, note: "gmgn failed" };
  }
}

