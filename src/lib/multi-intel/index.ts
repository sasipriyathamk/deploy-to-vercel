/**
 * Multi Intel: a token that 2+ distinct TRACKED wallets bought (any time). Sells never count.
 * It is a label + priority + alert only; it does not enter the Conf80 / A+ gates or any score.
 *
 * Source: raw_events (side = 'buy', not a failed tx) joined to the wallets table, so only currently tracked
 * wallets count. A buy needs a quote leg (SOL/WSOL/stable out, token in); an airdrop or plain transfer is
 * transfer_in and never counts. Recomputed from every buy for mints that saw a buy in the last day, so it is idempotent.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { ntfyBody, ntfyPayload, ntfyTitle, type NtfyFacts } from "@/lib/alerts/ntfy";
import { captureIntelEntries, captureLockEntries, removeIntelFor } from "@/lib/intel/capture";
import { flushIntelAlerts } from "@/lib/intel/alerts";
import { evaluateGate, INTEL_MIN_CONF, INTEL_WATCH_MIN_CONF, type GateResult } from "@/lib/intel/gate";

export const MULTI_INTEL_MIN_WALLETS = 2;
/** A token stays out of the archive sweep this long after the latest tracked-wallet buy. */
export const MULTI_INTEL_HOLD_HOURS = 6;

export type MultiWallet = { address: string; label: string; firstBuyAt: string | null };
export type MultiIntel = {
  wallets: number;
  labels: string[];
  detail: MultiWallet[];
  /** When the 2nd distinct wallet bought (the moment it became Multi Intel). */
  reachedAt: string;
  lastBuyAt: string | null;
};

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export function parseWallets(raw: unknown): MultiWallet[] {
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(v)) return [];
  return v.map((w) => {
    const o = (w ?? {}) as Record<string, unknown>;
    return { address: String(o.address ?? ""), label: String(o.label ?? "wallet"), firstBuyAt: iso(o.firstBuyAt) };
  });
}

export function multiFromRow(r: Record<string, unknown>): MultiIntel {
  const detail = parseWallets(r.wallets);
  return {
    wallets: asNumber(r.wallet_count) ?? detail.length,
    labels: detail.map((w) => w.label),
    detail,
    reachedAt: iso(r.reached_at) ?? new Date().toISOString(),
    lastBuyAt: iso(r.last_buy_at),
  };
}

/** Multi Intel rows by mint (one mint, or all). Never throws (table may not exist yet). */
export async function loadMultiMap(db: AppDb, mint?: string): Promise<Map<string, MultiIntel>> {
  try {
    const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mint, wallet_count, wallets, reached_at, last_buy_at FROM multi_intel
      WHERE wallet_count >= ${MULTI_INTEL_MIN_WALLETS} ${mint ? sql`AND mint = ${mint}` : sql``}`));
    return new Map(rows.map((r) => [String(r.mint), multiFromRow(r)]));
  } catch {
    return new Map();
  }
}

/**
 * Exact counts from raw_events for mints bought in the last day, ENABLED tracked wallets only (a disabled wallet
 * never makes or keeps a token Multi Intel). Counts can go down when a wallet is disabled; a mint that drops below
 * the minimum is demoted. Sells never count.
 */
export async function refreshMultiIntel(db: AppDb): Promise<{ touched: number; demoted: number }> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at, last_buy_at)
    SELECT f.mint, count(*)::int,
      jsonb_agg(jsonb_build_object('address', f.wallet, 'label', f.label, 'firstBuyAt', f.first_buy) ORDER BY f.first_buy),
      (array_agg(f.first_buy ORDER BY f.first_buy))[2], max(f.last_buy)
    FROM (
      SELECT r.mint, r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label,
        min(COALESCE(r.block_time, r.ingested_at)) AS first_buy, max(COALESCE(r.block_time, r.ingested_at)) AS last_buy
      FROM raw_events r JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM 'sniper_source'
      WHERE r.side = 'buy' AND r.mint IS NOT NULL AND NOT COALESCE(r.err, false)
        AND r.mint IN (SELECT mint FROM raw_events WHERE side = 'buy' AND mint IS NOT NULL AND ingested_at > now() - interval '1 day')
      GROUP BY r.mint, r.wallet, w.label
    ) f
    GROUP BY f.mint HAVING count(*) >= ${MULTI_INTEL_MIN_WALLETS}
    ON CONFLICT (mint) DO UPDATE SET
      wallets = EXCLUDED.wallets,
      wallet_count = EXCLUDED.wallet_count,
      reached_at = CASE WHEN multi_intel.wallet_count < ${MULTI_INTEL_MIN_WALLETS} THEN EXCLUDED.reached_at ELSE multi_intel.reached_at END,
      last_buy_at = EXCLUDED.last_buy_at,
      updated_at = now()
    WHERE EXCLUDED.wallet_count IS DISTINCT FROM multi_intel.wallet_count
       OR EXCLUDED.wallets IS DISTINCT FROM multi_intel.wallets
       OR EXCLUDED.last_buy_at IS DISTINCT FROM multi_intel.last_buy_at
    RETURNING mint`));
  // Resync every stored Multi Intel row from the buys that exist now. A count can only go down here: a wallet was
  // disabled, or an event was re-read as a transfer instead of a buy. Alerts are keyed on the count, so this never sends.
  const demoted = asRows<{ mint: string }>(await db.execute(sql`
    WITH real AS (
      SELECT f.mint, count(*)::int AS n,
        jsonb_agg(jsonb_build_object('address', f.wallet, 'label', f.label, 'firstBuyAt', f.first_buy) ORDER BY f.first_buy) AS wallets
      FROM (
        SELECT r.mint, r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label,
          min(COALESCE(r.block_time, r.ingested_at)) AS first_buy
        FROM raw_events r JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM 'sniper_source'
        WHERE r.side = 'buy' AND NOT COALESCE(r.err, false)
          AND r.mint IN (SELECT mint FROM multi_intel WHERE wallet_count >= ${MULTI_INTEL_MIN_WALLETS})
        GROUP BY r.mint, r.wallet, w.label
      ) f GROUP BY f.mint
    )
    UPDATE multi_intel m SET wallet_count = x.n, wallets = x.wallets, updated_at = now()
    FROM (
      SELECT m2.mint, COALESCE(real.n, 0) AS n, COALESCE(real.wallets, '[]'::jsonb) AS wallets
      FROM multi_intel m2 LEFT JOIN real ON real.mint = m2.mint
      WHERE m2.wallet_count >= ${MULTI_INTEL_MIN_WALLETS}
    ) x
    WHERE x.mint = m.mint AND x.n < m.wallet_count
    RETURNING m.mint`));
  return { touched: rows.length, demoted: demoted.length };
}

/**
 * One-off, after events were re-read from a buy to a transfer. Counts every tracked wallet whether or not it is
 * enabled, so a wallet that was merely disabled keeps its row and its sent alerts. Never sends anything.
 *  1. A multi:N alert row for a count the remaining real buys no longer reach was an alert for a fake count. It is
 *     logged to multi_intel_recount_log and deleted, so a real wallet reaching that count later still alerts once.
 *  2. A multi_intel row with fewer than 2 real buying wallets is not Multi Intel. It is logged and deleted, so the
 *     badge, the filter, the priority queue and the archive hold all drop it. A later real second buyer recreates it.
 * Rows that stay Multi Intel keep their notified_count.
 */
export async function removeFakeMultiIntel(db: AppDb, reason: string): Promise<{ alertRowsVoided: number; rowsRemoved: number; removed: string[] }> {
  const voided = asRows<{ mint: string }>(await db.execute(sql`
    WITH real AS (
      SELECT r.mint, count(DISTINCT r.wallet)::int AS n
      FROM raw_events r JOIN wallets w ON w.address = r.wallet
      WHERE r.side = 'buy' AND NOT COALESCE(r.err, false) AND r.mint IN (SELECT mint FROM multi_intel)
      GROUP BY r.mint
    ), doomed AS (
      SELECT n.mint, n.kind, substring(n.kind from 7)::int AS k, COALESCE(real.n, 0) AS real_n
      FROM keel_notifications n
      JOIN multi_intel m ON m.mint = n.mint
      LEFT JOIN real ON real.mint = n.mint
      WHERE n.kind ~ '^multi:[0-9]+$' AND substring(n.kind from 7)::int > COALESCE(real.n, 0)
    ), logged AS (
      INSERT INTO multi_intel_recount_log (mint, kind, old_count, new_count, reason)
      SELECT mint, kind, k, real_n, ${reason} FROM doomed RETURNING mint
    )
    DELETE FROM keel_notifications n USING doomed d WHERE n.mint = d.mint AND n.kind = d.kind
    RETURNING n.mint`));
  const removed = asRows<{ mint: string }>(await db.execute(sql`
    WITH real AS (
      SELECT r.mint, count(DISTINCT r.wallet)::int AS n
      FROM raw_events r JOIN wallets w ON w.address = r.wallet
      WHERE r.side = 'buy' AND NOT COALESCE(r.err, false) AND r.mint IN (SELECT mint FROM multi_intel)
      GROUP BY r.mint
    ), gone AS (
      SELECT m.mint, m.wallet_count AS old_count, COALESCE(real.n, 0) AS real_n
      FROM multi_intel m LEFT JOIN real ON real.mint = m.mint
      WHERE COALESCE(real.n, 0) < ${MULTI_INTEL_MIN_WALLETS}
    ), logged AS (
      INSERT INTO multi_intel_recount_log (mint, kind, old_count, new_count, reason)
      SELECT mint, 'row', old_count, real_n, ${reason} FROM gone RETURNING mint
    )
    DELETE FROM multi_intel m USING gone g WHERE m.mint = g.mint
    RETURNING m.mint`));
  await removeIntelFor(db, removed.map((r) => r.mint));
  return { alertRowsVoided: voided.length, rowsRemoved: removed.length, removed: removed.map((r) => r.mint) };
}

/** Held in the watch list (never archived by the sweep) while a tracked wallet bought within the hold window. */
export async function isMultiIntelActive(db: AppDb, mint: string): Promise<boolean> {
  try {
    const rows = asRows<{ n: unknown }>(await db.execute(sql`SELECT 1 AS n FROM multi_intel
      WHERE mint = ${mint} AND wallet_count >= ${MULTI_INTEL_MIN_WALLETS} AND last_buy_at > now() - make_interval(hours => ${MULTI_INTEL_HOLD_HOURS}) LIMIT 1`));
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Priority-refresh list: Multi Intel tokens still being tracked, newest buy first. */
export async function multiIntelMints(db: AppDb, limit = 30): Promise<string[]> {
  try {
    const rows = asRows<{ mint: string }>(await db.execute(sql`SELECT m.mint FROM multi_intel m JOIN tokens t ON t.mint = m.mint
      WHERE m.wallet_count >= ${MULTI_INTEL_MIN_WALLETS} AND t.status IN ('watching', 'candidate')
      ORDER BY (t.confidence >= ${INTEL_WATCH_MIN_CONF} AND t.confidence < ${INTEL_MIN_CONF}
          AND NOT EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = m.mint)) DESC,
        (NOT EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = m.mint)) DESC,
        m.last_buy_at DESC NULLS LAST LIMIT ${limit}`));
    return rows.map((r) => r.mint);
  } catch {
    return [];
  }
}

// ---- alert ----

export type MultiAlertFacts = {
  mint: string;
  symbol: string | null;
  name: string | null;
  count: number;
  previous: number;
  labels: string[];
  reachedAt: string | null;
  mcapUsd: number | null;
  liqUsd: number | null;
  confidence: number | null;
  locked: boolean;
};

export function multiIntelFacts(f: MultiAlertFacts): NtfyFacts {
  return {
    mint: f.mint,
    symbol: f.symbol,
    name: f.name,
    confidence: f.confidence,
    mcapUsd: f.mcapUsd,
    liqUsd: f.liqUsd,
    keelIntel: f.count,
    locked: f.locked,
  };
}

export function multiTitle(f: Pick<MultiAlertFacts, "symbol" | "mint" | "count" | "name" | "confidence" | "locked">): string {
  return ntfyTitle("multi_intel", {
    mint: f.mint,
    symbol: f.symbol,
    name: "name" in f ? f.name : null,
    confidence: "confidence" in f ? f.confidence : null,
    keelIntel: f.count,
    locked: Boolean("locked" in f && f.locked),
  });
}

export function multiBody(f: MultiAlertFacts): string {
  return ntfyBody(multiIntelFacts(f));
}

export function multiPayload(f: MultiAlertFacts, topic: string) {
  return ntfyPayload("multi_intel", multiIntelFacts(f), topic);
}

/**
 * Keel Intel alerts (entry + tier upgrades). See intel/alerts.ts: one entry alert per token ever, then at most one
 * "Keel Intel updated" per tier, deduped in the DB on intel_alerts (mint, tier). Entries are frozen first (unless the
 * caller already did, `capture: false`). A token that fails the gate waits: nothing is sent or marked. Never throws.
 */
export async function flushMultiIntelAlerts(
  db: AppDb,
  options?: { fetcher?: typeof fetch; limit?: number; gate?: Map<string, GateResult>; capture?: boolean },
): Promise<{ claimed: number; sent: number; skipped: number; upgrades: number }> {
  try {
    if (options?.capture !== false) {
      try {
        await captureIntelEntries(db, { gate: options?.gate });
        await captureLockEntries(db);
      } catch (error) {
        console.warn("[keel] intel capture", error instanceof Error ? error.message.slice(0, 120) : "error");
      }
    }
    return await flushIntelAlerts(db, { fetcher: options?.fetcher, limit: options?.limit });
  } catch (error) {
    console.warn("[keel] multi-intel alerts", error instanceof Error ? error.message.slice(0, 120) : "error");
    return { claimed: 0, sent: 0, skipped: 0, upgrades: 0 };
  }
}

/** Per-tick step: refresh counts, then alert. Never throws. */
export async function runMultiIntelStep(db: AppDb, deadline=Infinity): Promise<{ touched: number; sent: number;note?:string } | null> {
  let touched=0,sent=0;
  const expired=()=>Date.now()+1_000>=deadline;
  try {
    if(expired())return {touched,sent,note:"partial; counts deferred"};
    // Keep count refresh atomic and time-bounded. Failed/rolled-back work remains due.
    const boundedRun=Number.isFinite(deadline);
    const countFresh=boundedRun&&asRows(await db.execute(sql`SELECT 1 FROM pipeline_runs WHERE route='multi-intel-counts' AND finished_at> now()-interval '5 minutes' LIMIT 1`)).length>0;
    if(!countFresh)({touched}=boundedRun?await db.transaction(async tx=>{
      const bounded=new Proxy(tx,{get(target,key) {
        if(key==="execute")return async(query:Parameters<AppDb["execute"]>[0])=>{
          const remaining=Math.floor(deadline-Date.now()-800);
          if(remaining<=0)throw new Error("multi-intel deadline");
          await target.execute(sql.raw("SET LOCAL statement_timeout = '"+remaining+"ms'"));
          return target.execute(query);
        };
        const member=Reflect.get(target,key);return typeof member==="function"?member.bind(target):member;
      }}) as unknown as AppDb;
      const result=await refreshMultiIntel(bounded);
      await bounded.execute(sql`INSERT INTO pipeline_runs(route,started_at,finished_at) VALUES('multi-intel-counts',now(),now()) ON CONFLICT(route) DO UPDATE SET started_at=now(),finished_at=now()`);
      return result;
    }):await refreshMultiIntel(db));
    if(expired())return {touched,sent,note:"partial; capture deferred"};
    // Preserve multi-entry precedence when the same mint also has a qualifying lock.
    const multi=await captureIntelEntries(db,{deadline:Number.isFinite(deadline)?deadline-6_000:undefined});
    const lock=multi.entriesPartial?{entries:0,partial:true}:await captureLockEntries(db,{deadline:Number.isFinite(deadline)?deadline-4_000:undefined});
    // Frozen entries are still the only source of entry/upgrade alerts. Existing
    // durable unsent entries must not starve just because newly captured work is pending.
    const alerts=await flushIntelAlerts(db,{deadline});
    sent=alerts.sent;
    return {...(lock.partial||multi.partial||alerts.partial?{note:"partial; capture/alerts remain due"}:{}),touched,sent};
  } catch (error) {
    console.warn("[keel] multi-intel", error instanceof Error ? error.message.slice(0, 120) : "error");
    return null;
  }
}
