/**
 * CRY-59: pull extra token sources and hand new mints to the normal Keel pipeline (status 'seen' + enrich_t0),
 * exactly like a wallet discovery or the wallet-follow handoff. Existing tokens only get the source label.
 * Lease: pipeline_runs('sources'), at most one run per SOURCES_CFG.everyMin. Never throws.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { countProviderCalls, enqueueMintJobIfAbsent, insertTokenIfNew, recordProviderCall } from "@/lib/db/repo";
import { getDexSnapshots, providerFetch, redactSecrets } from "@/lib/market";
import { getState, setState } from "@/lib/gmgn/step";
import { metricsFromRank, snapshot } from "@/lib/gmgn/scores";
import { planDiscovery } from "@/lib/logic/junk";
import {
  SIGNAL_TYPES, SOURCES_CFG, unwrapGmgn, allowance, mergeCandidates, parseDexList, parseGmgnRank, parseGmgnSignals, prefilter, rankNew,
  type Candidate, type SkipReason, type SourceLabel,
} from "@/lib/sources/plan";
import { sourcesIngestEnabled } from "@/lib/sources/enabled";

const GMGN_HOST = "https://openapi.gmgn.ai";

export type SourcesRun = {
  skipped?: string;
  fetched: Partial<Record<string, number | string>>;
  candidates: number;
  known: number;
  labelled: number;
  inserted: number;
  insertedMints: { mint: string; sources: SourceLabel[]; mcap: number | null }[];
  skippedNew: Partial<Record<SkipReason | "cap" | "junk" | "backlog" | "unpriced", number>>;
  gmgnCalls: number;
  dexCalls: number;
  ms: number;
  notes: string[];
};

async function tryLease(db: AppDb, everyMin: number): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('sources', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE (pipeline_runs.finished_at IS NOT NULL AND pipeline_runs.started_at <= now() - make_interval(mins => ${everyMin}))
       OR pipeline_runs.started_at < now() - interval '3 minutes'
    RETURNING route`));
  return rows.length > 0;
}

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

async function gmgnCall(db: AppDb, key: string, method: "GET" | "POST", path: string, query: Record<string, string>, body?: unknown): Promise<unknown> {
  const params = new URLSearchParams({ ...query, timestamp: String(Math.floor(Date.now() / 1000)), client_id: crypto.randomUUID() });
  let status = 0;
  try {
    const res = await fetch(`${GMGN_HOST}${path}?${params}`, {
      method,
      headers: { "X-APIKEY": key, "Content-Type": "application/json" },
      body: body == null ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    status = res.status;
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status === 429) {
      const resetAt = Number(json?.reset_at) > 0 ? Number(json?.reset_at) * 1000 : Date.now() + 60_000;
      // Same pause key the scoring step honours, so a 429 here also protects scoring.
      await setState(db, "paused_until", String(Math.max(resetAt, Date.now() + 5_000))).catch(() => undefined);
      throw new Error("gmgn 429");
    }
    if (!res.ok || (json?.code != null && json.code !== 0)) throw new Error(`gmgn ${res.status}`);
    return json;
  } finally {
    await recordProviderCall(db, "gmgn", status).catch(() => undefined);
  }
}

/** Tiny shape summary for an unexpected payload (keys and lengths only, no values). */
function shapeOf(v: unknown, depth = 0): string {
  if (Array.isArray(v)) return `[${v.length}${v.length && depth < 2 ? ` of ${shapeOf(v[0], depth + 1)}` : ""}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).slice(0, 12).map((k) => (depth < 2 ? `${k}:${shapeOf((v as Record<string, unknown>)[k], depth + 1)}` : k)).join(",")}}`.slice(0, 300);
  return typeof v;
}

async function dexList(db: AppDb, path: string, label: SourceLabel, run: SourcesRun): Promise<Candidate[]> {
  try {
    run.dexCalls += 1;
    const res = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/${path}`);
    if (!res.ok) { run.fetched[path] = `HTTP ${res.status}`; return []; }
    const out = parseDexList(await res.json(), label);
    run.fetched[path] = out.length;
    return out;
  } catch (error) {
    run.fetched[path] = redactSecrets(error instanceof Error ? error.message : "error").slice(0, 60);
    return [];
  }
}

async function gmgnLists(db: AppDb, run: SourcesRun): Promise<Candidate[][]> {
  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) { run.notes.push("gmgn: no key"); return []; }
  const pausedUntil = Number(await getState(db, "paused_until"));
  if (Number.isFinite(pausedUntil) && pausedUntil > Date.now()) { run.notes.push("gmgn: paused (429)"); return []; }
  const used = await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000));
  const maxUsed = envInt("SOURCES_GMGN_MAX_USED", SOURCES_CFG.gmgnMaxUsedPerHour);
  if (used >= maxUsed) { run.notes.push(`gmgn: ${used} calls in the last hour >= ${maxUsed}, skipped to protect scoring`); return []; }
  const out: Candidate[][] = [];
  try {
    run.gmgnCalls += 1;
    const rank = parseGmgnRank(await gmgnCall(db, key, "GET", "/v1/market/rank", { chain: "sol", interval: "5m", order_by: "volume", direction: "desc", limit: "50" }));
    run.fetched.gmgn_rank_5m = rank.length;
    out.push(rank);
  } catch (error) {
    run.fetched.gmgn_rank_5m = error instanceof Error ? error.message.slice(0, 60) : "error";
    if (String(run.fetched.gmgn_rank_5m).includes("429")) return out;
  }
  // token_signal types 4/12/20 came back as an empty list on our key in every live run (30 Nov), so it is off by default
  // to save the GMGN budget. SOURCES_GMGN_SIGNALS=1 turns it back on.
  if (process.env.SOURCES_GMGN_SIGNALS !== "1") return out;
  try {
    run.gmgnCalls += 1;
    // One group, no server-side MC filter (with mc_min/mc_max GMGN returned an empty list); the prefilter applies the band.
    const groups = [{ signal_type: SIGNAL_TYPES }];
    const body = await gmgnCall(db, key, "POST", "/v1/market/token_signal", {}, { chain: "sol", groups });
    const sig = parseGmgnSignals(body);
    run.fetched.gmgn_signal = sig.length;
    if (sig.length === 0) run.notes.push(`gmgn signal shape: ${shapeOf(unwrapGmgn(body))}`);
    out.push(sig);
  } catch (error) {
    run.fetched.gmgn_signal = error instanceof Error ? error.message.slice(0, 60) : "error";
  }
  return out;
}

/** Labels onto tokens + token_sources upsert (one statement each). */
async function recordLabels(db: AppDb, rows: { mint: string; sources: SourceLabel[]; mcap: number | null; inserted: boolean }[]): Promise<void> {
  if (rows.length === 0) return;
  const flat = rows.flatMap((r) => r.sources.map((s) => ({ mint: r.mint, source: s, mcap: r.mcap, inserted: r.inserted })));
  const json = JSON.stringify(flat);
  await db.execute(sql`INSERT INTO token_sources (mint, source, first_mcap_usd, inserted)
    SELECT v.mint, v.source, v.mcap, v.inserted FROM jsonb_to_recordset(${json}::jsonb) AS v(mint text, source text, mcap float8, inserted boolean)
    ON CONFLICT (mint, source) DO UPDATE SET last_seen_at = now(), hits = token_sources.hits + 1`);
  await db.execute(sql`UPDATE tokens t SET discovery_sources = (
      SELECT array_agg(DISTINCT s) FROM unnest(COALESCE(t.discovery_sources, '{}'::text[]) || v.srcs) AS s)
    FROM (SELECT x.mint, array_agg(DISTINCT x.source) AS srcs FROM jsonb_to_recordset(${json}::jsonb) AS x(mint text, source text) GROUP BY x.mint) v
    WHERE t.mint = v.mint AND NOT (COALESCE(t.discovery_sources, '{}'::text[]) @> v.srcs)`);
}

export async function runSources(db: AppDb, opts: { force?: boolean } = {}): Promise<SourcesRun> {
  const started = Date.now();
  const run: SourcesRun = { fetched: {}, candidates: 0, known: 0, labelled: 0, inserted: 0, insertedMints: [], skippedNew: {}, gmgnCalls: 0, dexCalls: 0, ms: 0, notes: [] };
  if (!sourcesIngestEnabled()) return { ...run, skipped: "disabled" };
  const everyMin = envInt("SOURCES_EVERY_MIN", SOURCES_CFG.everyMin);
  if (!opts.force && !(await tryLease(db, everyMin))) return { ...run, skipped: "lease held or ran < interval ago" };
  try {
    // 1) Pull every list (Dex first: free and does not touch the GMGN budget).
    const lists: Candidate[][] = [
      await dexList(db, "token-boosts/latest/v1", "dex_boost", run),
      await dexList(db, "token-boosts/top/v1", "dex_boost", run),
      await dexList(db, "token-profiles/latest/v1", "dex_paid", run),
      await dexList(db, "ads/latest/v1", "dex_paid", run),
      ...(await gmgnLists(db, run)),
    ];
    const merged = mergeCandidates(lists);
    const all = merged.filter((c) => planDiscovery(c.mint).action === "track");
    if (merged.length > all.length) run.skippedNew.junk = merged.length - all.length;
    run.candidates = all.length;
    if (all.length === 0) return run;

    // 2) Dedupe against Keel.
    const mints = JSON.stringify(all.map((c) => c.mint));
    const knownRows = asRows<{ mint: string; status: string; last_checked_at: unknown }>(await db.execute(sql`
      SELECT mint, status, last_checked_at FROM tokens WHERE mint IN (SELECT jsonb_array_elements_text(${mints}::jsonb))`));
    const known = new Map(knownRows.map((r) => [r.mint, r]));
    const existing = all.filter((c) => known.has(c.mint));
    run.known = existing.length;
    await recordLabels(db, existing.map((c) => ({ mint: c.mint, sources: c.sources, mcap: c.mcapUsd, inserted: false })));
    run.labelled = existing.length;
    for (const c of existing) {
      const k = known.get(c.mint)!;
      if (k.status === "seen" && k.last_checked_at == null) await enqueueMintJobIfAbsent(db, "enrich_t0", c.mint);
    }

    // 3) New mints: throttles, price unknown Dex-only ones in one batch, prefilter, cap.
    let fresh = all.filter((c) => !known.has(c.mint));
    if (fresh.length === 0) return run;
    const [jobsRow] = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM pipeline_jobs WHERE status = 'pending' AND run_after <= now()`));
    const pending = asNumber(jobsRow?.n) ?? 0;
    if (pending >= envInt("SOURCES_MAX_PENDING_JOBS", SOURCES_CFG.maxPendingJobs)) {
      run.notes.push(`queue has ${pending} due jobs: no new mints this run`);
      run.skippedNew.backlog = fresh.length;
      return run;
    }
    const [blRow] = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens
      WHERE status IN ('watching', 'candidate') AND gmgn_at IS NULL AND confidence >= 70`));
    const backlog = asNumber(blRow?.n) ?? 0;
    if (backlog >= envInt("SOURCES_GMGN_BACKLOG", SOURCES_CFG.gmgnBacklogThrottle)) {
      const before = fresh.length;
      fresh = fresh.filter((c) => c.gmgnRow);
      run.skippedNew.backlog = before - fresh.length;
      run.notes.push(`GMGN first-fetch backlog ${backlog}: only pre-scored GMGN mints added`);
    }
    const unpriced = fresh.filter((c) => c.mcapUsd == null).slice(0, 30);
    if (unpriced.length) {
      try {
        run.dexCalls += 1;
        const snaps = await getDexSnapshots(db, unpriced.map((c) => c.mint));
        for (const c of unpriced) {
          const s = snaps.get(c.mint);
          if (!s) continue;
          c.mcapUsd = s.mcapUsd;
          c.liqUsd = s.liqUsd;
          const created = s.pairCreatedAt ? Date.parse(s.pairCreatedAt) : NaN;
          if (Number.isFinite(created)) c.createdAt = created;
        }
      } catch (error) {
        run.notes.push(`dex batch: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 80)}`);
      }
    }
    const eligible: Candidate[] = [];
    for (const c of fresh) {
      const why = prefilter(c);
      if (why) run.skippedNew[why] = (run.skippedNew[why] ?? 0) + 1;
      else eligible.push(c);
    }
    const [dayRow] = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens
      WHERE discovery_source IS NOT NULL AND first_seen_at > now() - interval '24 hours'`));
    const cfg = { ...SOURCES_CFG, maxNewPerRun: envInt("SOURCES_MAX_NEW_PER_RUN", SOURCES_CFG.maxNewPerRun), maxNewPerDay: envInt("SOURCES_MAX_NEW_PER_DAY", SOURCES_CFG.maxNewPerDay) };
    const slots = allowance(asNumber(dayRow?.n) ?? 0, cfg);
    const picked = rankNew(eligible).slice(0, slots);
    if (eligible.length > picked.length) run.skippedNew.cap = eligible.length - picked.length;

    // 4) Insert exactly like a wallet discovery: status 'seen', score 50, enrich_t0. No wallet fields.
    const now = new Date();
    const added: { mint: string; sources: SourceLabel[]; mcap: number | null; inserted: boolean }[] = [];
    for (const c of picked) {
      const created = await insertTokenIfNew(db, { mint: c.mint, status: "seen", score: 50, firstSeenAt: now });
      if (!created) continue;
      await db.execute(sql`UPDATE tokens SET discovery_source = ${c.sources[0]}, discovery_sources = ${`{${c.sources.join(",")}}`}::text[] WHERE mint = ${c.mint} AND (discovery_source IS DISTINCT FROM ${c.sources[0]} OR discovery_sources IS DISTINCT FROM ${`{${c.sources.join(",")}}`}::text[])`);
      if (c.gmgnRow) {
        // Pre-seed GMGN scores from the list row (same metricsFromRank the scoring step uses) so this mint does not join
        // the first-fetch enrichment backlog. gmgn_at = now(): the normal 10-min TTL refresh still applies once conf >= 70.
        const snap = { ...snapshot(metricsFromRank(c.gmgnRow)), at: Date.now() };
        await db.execute(sql`UPDATE tokens SET gmgn = ${JSON.stringify(snap)}::jsonb, gmgn_at = now() WHERE mint = ${c.mint}`);
      }
      await enqueueMintJobIfAbsent(db, "enrich_t0", c.mint);
      added.push({ mint: c.mint, sources: c.sources, mcap: c.mcapUsd, inserted: true });
      run.insertedMints.push({ mint: c.mint, sources: c.sources, mcap: c.mcapUsd == null ? null : Math.round(c.mcapUsd) });
    }
    await recordLabels(db, added);
    run.inserted = added.length;
    return run;
  } catch (error) {
    run.notes.push(`failed: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 160)}`);
    console.warn("[keel] sources", run.notes.at(-1));
    return run;
  } finally {
    run.ms = Date.now() - started;
    if (!run.skipped) {
      await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'sources'`).catch(() => undefined);
      await db.execute(sql`INSERT INTO source_runs (result) VALUES (${JSON.stringify(run)}::jsonb)`).catch(() => undefined);
      await db.execute(sql`DELETE FROM source_runs WHERE at < now() - interval '14 days'`).catch(() => undefined);
    }
  }
}
