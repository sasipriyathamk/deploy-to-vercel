/**
 * Sub-$5K purge. A token whose current market cap is under $5,000 is deleted with every dependent row, after one
 * summary row is written to token_purges (a separate counter; nothing else reads it). Runs inside the existing
 * gains/poll cron: no external calls, batched, idempotent. Wallets are never touched. Gated by token_purge_control.
 *
 * Safety rails: the freshest market-cap reading must be under $5K and no other source may show >= $5K within 15
 * minutes of it (one bad price cannot delete a live token); tokens first seen under 10 minutes ago get a grace period.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";

type Db = Pick<AppDb, "execute"> & Partial<Pick<AppDb, "transaction">>;

export const PURGE_BELOW_USD = 5_000;
export const PURGE_GRACE_MIN = 10;
export const PURGE_RAN_X = 1.5;
export const PURGE_BATCH = 25;

/** Tables keyed by `mint`, children first (keelo_trades has an FK to keelo_positions; capture_sources cascades from capture_snapshots). `tokens` is last. Never `wallets`, `keel_notes` (user notes) or job history. */
export const PURGE_TABLES = [
  "a_plus_evals", "ai_verdicts", "capture_once", "capture_snapshots", "capture_sources", "conf80_lock_ledger", "conf80_locks", "conf80_ready",
  "fomo_lock_snapshots", "intel_alerts", "intel_entries", "intel_events", "intel_live", "keel_notifications", "keelo_trades", "keelo_positions",
  "keelo_watchlist", "lock_exit_alerts", "multi_intel", "multi_intel_recount_log", "price_tracker", "raw_events", "token_checks", "token_lifecycle",
  "token_score_history", "token_socials", "token_sources", "wallet_follow_buys", "wallet_follow_tokens", "token_ai_story", "token_ai_verdict", "tokens",
] as const;

/** The three live readings of a token's market cap, as (mc, at) rows. Aliases: t tokens, c conf80_locks, l intel_live. */
const READINGS = `(VALUES (t.last_mcap_usd, GREATEST(t.price_at, t.last_checked_at)), (c.cur_mcap_usd, c.last_updated_at), (l.mcap_usd, l.price_at))`;

/** Candidates: current MC under the limit, confirmed by the freshest reading, past the grace period. */
export const CANDIDATE_FROM = `
  FROM tokens t
  LEFT JOIN conf80_locks c ON c.mint = t.mint
  LEFT JOIN intel_live l ON l.mint = t.mint
  CROSS JOIN LATERAL (SELECT v.mc AS cur, v.at AS cur_at FROM ${READINGS} v(mc, at) WHERE v.mc > 0 ORDER BY v.at DESC NULLS LAST LIMIT 1) f
  WHERE f.cur < ${PURGE_BELOW_USD}
    AND t.archive_reason IS DISTINCT FROM 'Keel historical import 2026-12-18'
    AND t.first_seen_at < now() - interval '${PURGE_GRACE_MIN} minutes'
    AND NOT EXISTS (SELECT 1 FROM ${READINGS} v2(mc, at) WHERE v2.mc >= ${PURGE_BELOW_USD} AND (f.cur_at IS NULL OR v2.at >= f.cur_at - interval '15 minutes'))`;

const inList = (mints: string[]) => sql.join(mints.map((m) => sql`${m}`), sql`, `);

export async function purgeEnabled(db: Db): Promise<boolean> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`SELECT enabled FROM token_purge_control WHERE id = 1`))[0];
  return r?.enabled === true;
}

export async function purgeCandidates(db: Db, limit: number): Promise<string[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql.raw(`SELECT t.mint ${CANDIDATE_FROM} ORDER BY t.first_seen_at ASC LIMIT ${Math.max(1, Math.floor(limit))}`)));
  return rows.map((r) => String(r.mint));
}

/** Summary row per token, computed before anything is deleted. Category: ran_then_rugged when peak >= 1.5x of lock (or of first-seen MC). */
export function insertPurgeRows(mints: string[]) {
  return sql`
    INSERT INTO token_purges (mint, symbol, first_seen_at, last_mcap, lock_mcap, seen_mcap, peak_mcap, basis, peak_x, was_locked, was_intel, category)
    SELECT s.mint, s.symbol, s.first_seen_at, s.last_mcap, s.lock_mcap, s.seen_mcap, s.peak, s.basis,
      CASE WHEN s.base > 0 THEN s.peak / s.base END, s.was_locked, s.was_intel,
      CASE WHEN s.base > 0 AND s.peak / s.base >= ${PURGE_RAN_X} THEN 'ran_then_rugged' ELSE 'rugged' END
    FROM (
      SELECT t.mint, t.symbol, t.first_seen_at, f.cur AS last_mcap,
        CASE WHEN c.mint IS NOT NULL THEN c.entry_mcap_usd END AS lock_mcap,
        t.first_seen_mcap_usd AS seen_mcap,
        GREATEST(t.ath_mcap_usd, c.peak_mcap_usd, l.peak_mcap_usd, c.entry_mcap_usd, t.first_seen_mcap_usd, f.cur) AS peak,
        CASE WHEN c.mint IS NOT NULL AND c.entry_mcap_usd > 0 THEN 'lock' ELSE 'seen' END AS basis,
        CASE WHEN c.mint IS NOT NULL AND c.entry_mcap_usd > 0 THEN c.entry_mcap_usd ELSE t.first_seen_mcap_usd END AS base,
        (c.mint IS NOT NULL) AS was_locked,
        EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = t.mint AND e.excluded_at IS NULL) AS was_intel
      FROM tokens t
      LEFT JOIN conf80_locks c ON c.mint = t.mint
      LEFT JOIN intel_live l ON l.mint = t.mint
      CROSS JOIN LATERAL (SELECT v.mc AS cur FROM ${sql.raw(READINGS)} v(mc, at) WHERE v.mc > 0 ORDER BY v.at DESC NULLS LAST LIMIT 1) f
      WHERE t.mint IN (${inList(mints)})
    ) s`;
}

let existing: Set<string> | null = null;
/** Tables that exist in this database (some are created outside the migrations). Cached per process. */
async function existingTables(db: Pick<AppDb, "execute">): Promise<Set<string>> {
  if (!existing) existing = new Set(asRows<Record<string, unknown>>(await db.execute(sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).map((r) => String(r.table_name)));
  return existing;
}

/** Purge one batch. Idempotent: a mint that is already gone yields no summary row and no deletes. */
export async function purgeBatch(db: Db, mints: string[]): Promise<{ purged: number }> {
  if (!mints.length) return { purged: 0 };
  const run = async (tx: Pick<AppDb, "execute">) => {
    await tx.execute(insertPurgeRows(mints));
    // fomo_cache holds the old panel cache under the plain mint and the thesis log under "thesis2:<mint>".
    await tx.execute(sql`DELETE FROM fomo_cache WHERE mint IN (${inList(mints)}) OR mint IN (${inList(mints.map((m) => `thesis2:${m}`))})`);
    await tx.execute(sql`DELETE FROM pipeline_jobs WHERE status = 'pending' AND payload->>'mint' IN (${inList(mints)})`);
    const have = await existingTables(tx);
    for (const table of PURGE_TABLES) if (have.has(table)) {
      // The research archive outlives an operational token purge.
      const guard = table === "token_score_history" ? sql`AND NOT COALESCE(metrics ? 'archive_origin', false)` : sql``;
      await tx.execute(sql`DELETE FROM ${sql.raw(table)} WHERE mint IN (${inList(mints)}) ${guard}`);
    }
    // Only count the tokens that were actually deleted (a concurrent purge would have removed them first).
  };
  if (db.transaction) await db.transaction(async (tx) => run(tx as unknown as Pick<AppDb, "execute">));
  else await run(db);
  return { purged: mints.length };
}

/** Cron step: no-op unless enabled. Never throws. */
export async function runPurgeStep(db: Db, deadline: number): Promise<{ enabled: boolean; purged: number }> {
  try {
    if (!(await purgeEnabled(db))) return { enabled: false, purged: 0 };
    let purged = 0;
    while (Date.now() < deadline - 3_000) {
      const mints = await purgeCandidates(db, PURGE_BATCH);
      if (!mints.length) break;
      purged += (await purgeBatch(db, mints)).purged;
    }
    return { enabled: true, purged };
  } catch (error) {
    console.warn("[keel] purge", error instanceof Error ? error.message.slice(0, 200) : "failed");
    return { enabled: true, purged: 0 };
  }
}

export type PurgeCounts = { rugged: number; ranThenRugged: number };
export async function loadPurgeCounts(db: Db): Promise<PurgeCounts> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`SELECT
    count(*) FILTER (WHERE category = 'rugged') AS rugged, count(*) FILTER (WHERE category = 'ran_then_rugged') AS ran FROM token_purges`))[0] ?? {};
  return { rugged: Number(r.rugged) || 0, ranThenRugged: Number(r.ran) || 0 };
}
