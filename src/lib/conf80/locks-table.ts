import { sql } from "drizzle-orm";
import { WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { parseWallets } from "@/lib/multi-intel";
import type { TradeVerdict } from "@/lib/trade/plan";
import { exitAlertRowFrom, verdictFromRow, type ExitAlertRow } from "@/lib/trade/exit-alerts";

/**
 * One row per Conf80 lock, from data Keel already stores (no provider calls):
 * conf80_locks (entry/current/peak), the lock capture snapshot (fields + decision record),
 * a_plus_evals, tokens.gmgn and Keel's smart_wallets list.
 *
 * Smart money = GMGN smart_degen_count (the "SM n" tag on the board): the lock snapshot's
 * captured value, else the GMGN value frozen in the lock snapshot's Keel state, else the
 * token's current GMGN value (flagged smSource = "now").
 * keelSmart = how many of Keel's own smart_wallets list have this mint in their seen tokens.
 */
export type LockTableRow = {
  mint: string;
  symbol: string | null;
  lockedAt: string;
  lockMcap: number | null;
  curMcap: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  peakAt: string | null;
  peakMcap: number | null;
  smart: number | null;
  smSource: "lock" | "now" | null;
  smartNow: number | null;
  keelSmart: number;
  aPlus: boolean;
  aPlusAt: string | null;
  lockConfidence: number | null;
  curConfidence: number | null;
  top10: number | null;
  insiders: number | null;
  rugScore: number | null;
  lpLocked: number | null;
  liq: number | null;
  chgH1: number | null;
  readyAt: string | null;
  crossedAt: string | null;
  /** When the price was last observed (ISO). */
  priceAt: string | null;
  /** Multi Intel: distinct tracked wallets that bought (null = fewer than 2), their labels. */
  multiWallets: number | null;
  multiLabels: string[];
  /** Re-lock: this mint was locked before (first lock kept in conf80_lock_ledger). Excluded from first-lock stats. */
  relock: boolean;
  firstLockedAt: string | null;
  firstLockMcap: number | null;
  /** A+ as of the lock (first evaluation at/after the lock); null = not evaluated yet. */
  aPlusAtLock: boolean | null;
  /** Qualified A+ only after the lock. */
  laterAPlus: boolean;
  /** Locked without top-10/insider data (held the max ~10 min, RugCheck never returned it). */
  holdersUnverified: boolean;
  /** Locked while the token was still on the bonding curve. */
  preGraduation: boolean;
  /** Legacy lock below the $11K minimum (locked before the minimum existed). */
  legacySubMin: boolean;
  /** No GMGN safety captured within the entry window. */
  safetyPending: boolean;
  /** RugCheck insider-network share of supply (%). */
  insiderSupplyPct: number | null;
  tags: string[];
  /** Tradeable / Skip label (label only), entry momentum and the age bucket at lock. */
  trade: TradeVerdict & { archetype: string; momentum: number | null };
  /** Exit alerts stored for this lock, oldest first. */
  exitAlerts: ExitAlertRow[];
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
export const LOCK_MIN_MCAP_USD = 11_000;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export async function loadLockTable(db: AppDb): Promise<LockTableRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.mint, COALESCE(c.symbol, t.symbol) AS symbol, c.locked_at, c.entry_mcap_usd, c.cur_mcap_usd, c.gain_pct,
      c.peak_gain_pct, c.peak_at, c.peak_mcap_usd, GREATEST(t.price_at, t.last_checked_at) AS price_at, c.entry_confidence, c.cur_confidence, c.entry_liq_usd, c.ready_at, c.mcap_crossed_at,
      t.gmgn->>'smartDegen' AS sm_now,
      s.fields->'smart_count'->>'v' AS sm_snap, s.keel_state->'gmgn'->>'smartDegen' AS sm_frozen,
      s.fields->'lp_locked_pct'->>'v' AS lp, s.fields->'liq_usd'->>'v' AS liq_snap,
      COALESCE(s.keel_state->>'top10_pct', t.top10_pct::text) AS top10, t.insider_supply_pct,
      c.relock, c.first_locked_at, c.first_entry_mcap_usd, c.a_plus_at_lock, c.holders_unverified, c.pre_graduation,
      (c.entry_safety IS NULL) AS safety_pending, s.keel_state->>'rug_insiders' AS insiders, s.keel_state->>'rug_score' AS rug,
      s.keel_state->>'chg_h1' AS chg_h1,
      a.first_qualified_at,
      (SELECT count(*) FROM smart_wallets w WHERE c.mint = ANY(w.seen_mints)) AS keel_smart,
      mi.wallet_count AS multi_n, mi.wallets AS multi_wallets,
      c.entry_momentum, t.pair_created_at, t.gmgn->>'createdAt' AS gmgn_created,
      (SELECT json_agg(json_build_object('kind', x.kind, 'fired_at', x.fired_at, 'mode', x.mode, 'mcap_usd', x.mcap_usd, 'multiple', x.multiple, 'note', x.note, 'push_status', x.push_status) ORDER BY x.fired_at, x.id)
         FROM lock_exit_alerts x WHERE x.mint = c.mint AND x.locked_at = c.locked_at) AS exit_alerts
    FROM conf80_locks c
    LEFT JOIN tokens t ON t.mint = c.mint
    LEFT JOIN LATERAL (SELECT fields, keel_state FROM capture_snapshots x WHERE x.mint = c.mint AND x.kind = 'lock' ORDER BY x.id LIMIT 1) s ON true
    LEFT JOIN a_plus_evals a ON a.mint = c.mint
    LEFT JOIN multi_intel mi ON mi.mint = c.mint AND mi.wallet_count >= 2
    WHERE ${sql.raw(WALLET_ORIGIN_SQL)}
    ORDER BY c.locked_at DESC`));
  return rows.map((r) => {
    const snap = num(r.sm_snap) ?? num(r.sm_frozen);
    const now = num(r.sm_now);
    const lockMcap = num(r.entry_mcap_usd);
    const relock = r.relock === true || r.relock === "t";
    const aPlusAtLock = r.a_plus_at_lock == null ? null : r.a_plus_at_lock === true || r.a_plus_at_lock === "t";
    const aPlus = r.first_qualified_at != null;
    const holdersUnverified = r.holders_unverified === true || r.holders_unverified === "t";
    const preGraduation = r.pre_graduation === true || r.pre_graduation === "t";
    const legacySubMin = lockMcap != null && lockMcap < LOCK_MIN_MCAP_USD;
    const safetyPending = r.safety_pending === true || r.safety_pending === "t";
    const tags = [
      relock ? "re-lock" : null,
      holdersUnverified ? "unverified" : null,
      preGraduation ? "pre-migration" : null,
      legacySubMin ? "legacy <$11K" : null,
      safetyPending ? "safety pending" : null,
    ].filter((x): x is string => x != null);
    return {
      mint: String(r.mint),
      symbol: (r.symbol as string | null) ?? null,
      lockedAt: iso(r.locked_at)!,
      lockMcap: num(r.entry_mcap_usd),
      curMcap: num(r.cur_mcap_usd),
      gainPct: num(r.gain_pct),
      peakGainPct: num(r.peak_gain_pct),
      peakAt: iso(r.peak_at),
      peakMcap: num(r.peak_mcap_usd),
      smart: snap ?? now,
      smSource: snap != null ? "lock" : now != null ? "now" : null,
      smartNow: now,
      keelSmart: Number(r.keel_smart) || 0,
      aPlus,
      aPlusAt: iso(r.first_qualified_at),
      lockConfidence: num(r.entry_confidence),
      curConfidence: num(r.cur_confidence),
      top10: num(r.top10),
      insiders: num(r.insiders),
      rugScore: num(r.rug),
      lpLocked: num(r.lp),
      liq: num(r.liq_snap) ?? num(r.entry_liq_usd),
      chgH1: num(r.chg_h1),
      readyAt: iso(r.ready_at),
      crossedAt: iso(r.mcap_crossed_at),
      priceAt: iso(r.price_at),
      multiWallets: num(r.multi_n),
      multiLabels: parseWallets(r.multi_wallets).map((w) => w.label),
      relock,
      firstLockedAt: iso(r.first_locked_at),
      firstLockMcap: num(r.first_entry_mcap_usd),
      aPlusAtLock,
      laterAPlus: aPlus && aPlusAtLock !== true,
      holdersUnverified,
      preGraduation,
      legacySubMin,
      safetyPending,
      insiderSupplyPct: num(r.insider_supply_pct),
      tags,
      trade: { ...verdictFromRow(r), momentum: num(r.entry_momentum) },
      exitAlerts: (Array.isArray(r.exit_alerts) ? (r.exit_alerts as Record<string, unknown>[]) : []).map(exitAlertRowFrom),
    };
  });
}

export { SM_BUCKETS_ASKED, SM_BUCKETS_WIDE, bucketStats, type BucketStat } from "@/lib/conf80/locks-stats";
