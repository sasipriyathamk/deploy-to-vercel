/**
 * The Keel Intel gate. A Multi Intel token becomes a Keel Intel entry, and sends its ntfy, only when ALL hold:
 *   1. 2+ distinct enabled tracked wallets really bought it (multi_intel.wallet_count >= 2),
 *   2. Keel conf >= 80,
 *   3. fresh market cap >= $11K, with the same freshness rule the Conf80 lock uses (observed within CONF80_MCAP_FRESH_MIN).
 * A token that reaches x2 but fails 2 or 3 waits. The first moment all three hold is the entry. A later count
 * increase (x3, x4) alerts only if the gate passes at that moment.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { CONF80_EFF_MCAP_SQL } from "@/lib/conf80/book";
import { CONF80_MIN_MCAP_USD, ENTRY_MAX_MCAP_USD } from "@/lib/market-bands";

export const INTEL_MIN_WALLETS = 2;
export const INTEL_MIN_CONF = 80;
/** 2+ real buys with conf in [70, 80) sit on the watch list: re-scored on the live cadence, enter the first time conf >= 80. */
/** Frozen entry conf meets the current Intel floor. Legacy rows below it stay in intel_entries and are filtered out of lists, counts and win rate. */
export const INTEL_FROZEN_CONF_OK = sql`(e.snapshot->>'conf')::float8 >= ${INTEL_MIN_CONF}`;
export const INTEL_WATCH_MIN_CONF = 70;
export const isWatchConf = (conf: number | null | undefined): boolean => conf != null && Number.isFinite(conf) && conf >= INTEL_WATCH_MIN_CONF && conf < INTEL_MIN_CONF;
export const INTEL_MIN_MCAP_USD = CONF80_MIN_MCAP_USD;
/**
 * CRY-53: the MC band is $11K to $15M AT ENTRY. A token whose frozen entry MC is above this is still logged as an entry
 * (visible, marked "log only") but is left out of every win rate, stat and P&L number, and never sends an ntfy entry or
 * upgrade alert. Exactly $15M is inside the band. The cap looks at the entry MC only: a later move above it changes nothing.
 * It is derived from the frozen entry MC, so it also covers existing entries without touching the insert-only table.
 */
export const INTEL_MAX_MCAP_USD = ENTRY_MAX_MCAP_USD;
export const isLogOnly = (entryMcap: number | null | undefined): boolean => entryMcap != null && Number.isFinite(entryMcap) && entryMcap > INTEL_MAX_MCAP_USD;
/**
 * Tokens that reached x2 before this moment were alerted under the old rule (no conf / MC filter). They are never
 * re-alerted; their Keel Intel entry is reconstructed from stored history. Anything later is gated live.
 */
export const INTEL_GATE_FROM_MS = Date.parse("2026-11-29T01:20:00+05:30");

export type GateVerdict = { pass: boolean; why: string[] };
export type GateResult = GateVerdict & { mint: string; count: number; conf: number | null; mcap: number | null };

const k = (v: number) => (v >= 100_000 ? `$${Math.round(v / 1000)}K` : `$${Math.round(v).toLocaleString("en-US")}`);
const c = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** Pure rule. `mcap` is the FRESH market cap (null = unknown or stale, which waits). */
export function gateVerdict(conf: number | null | undefined, mcap: number | null | undefined, count = INTEL_MIN_WALLETS): GateVerdict {
  const why: string[] = [];
  if (count < INTEL_MIN_WALLETS) why.push(`${count} wallet${count === 1 ? "" : "s"}`);
  if (conf == null || !Number.isFinite(conf)) why.push("no Keel conf yet");
  else if (conf < INTEL_MIN_CONF) why.push(`conf ${c(conf)} < ${INTEL_MIN_CONF}`);
  if (mcap == null || !Number.isFinite(mcap) || !(mcap > 0)) why.push("no fresh MC");
  else if (mcap < INTEL_MIN_MCAP_USD) why.push(`MC ${k(mcap)} < ${k(INTEL_MIN_MCAP_USD)}`);
  return { pass: why.length === 0, why };
}

/** Gate for every current Multi Intel token (or the given mints), using the same fresh-MC rule as the lock. */
export async function evaluateGate(db: AppDb, mints?: string[]): Promise<Map<string, GateResult>> {
  const filter = mints && mints.length > 0 ? sql`AND m.mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})` : sql``;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT m.mint, m.wallet_count, t.confidence, ${sql.raw(CONF80_EFF_MCAP_SQL)} AS eff_mcap
    FROM multi_intel m JOIN tokens t ON t.mint = m.mint
    WHERE m.wallet_count >= ${INTEL_MIN_WALLETS} ${filter}
      AND NOT EXISTS (SELECT 1 FROM intel_entries x WHERE x.mint = m.mint AND x.excluded_at IS NOT NULL)`));
  const out = new Map<string, GateResult>();
  for (const r of rows) {
    const count = asNumber(r.wallet_count) ?? 0;
    const conf = asNumber(r.confidence);
    const mcap = asNumber(r.eff_mcap);
    out.set(String(r.mint), { mint: String(r.mint), count, conf, mcap, ...gateVerdict(conf, mcap, count) });
  }
  return out;
}

/**
 * Second entry path (CRY-48): a Conf80 lock whose frozen conf is >= INTEL_LOCK_MIN_CONF enters Keel Intel and alerts once,
 * with or without 2 wallet buys. The $11K MC floor is the same one the lock itself enforces. Chosen from lock history:
 * 85 keeps the 2x rate at ~24% (12% at 81) for ~14 new alerts a day (~110 a day at 81).
 */
export const INTEL_LOCK_MIN_CONF = 85;
/** Only locks made from this moment on enter this way (no retroactive entries or alerts). Set to the deploy time. */
export const INTEL_LOCK_FROM_MS = Date.parse("2026-11-29T16:20:00+05:30");
/** Tests (and an emergency override) can move the start with INTEL_LOCK_FROM_MS=<epoch ms>. */
export function lockFromMs(): number {
  const v = Number(process.env.INTEL_LOCK_FROM_MS);
  return process.env.INTEL_LOCK_FROM_MS?.trim() && Number.isFinite(v) ? v : INTEL_LOCK_FROM_MS;
}
/** A lock noticed later than this after it happened is not alerted (an outage must not replay old locks). */
export const INTEL_LOCK_MAX_AGE_MIN = 60;
