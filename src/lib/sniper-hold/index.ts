/**
 * Sniper hold lane.
 *
 * A wallet with wallets.role = 'sniper_source' (Seed sniper) only brings tokens in. A token it pushes
 * that no other enabled wallet has bought is held: tokens.sniper_hold = true, status stays 'seen',
 * no enrich_t0, so it is not scored, not locked, not alerted, and hidden from the main feed.
 *
 * A held token is promoted (sniper_hold = false + enrich_t0) when
 *   - any other enabled, non-sniper wallet buys it, or
 *   - a cheap batched DexScreener recheck sees market cap >= SNIPER_PROMOTE_MCAP_USD ($11K, the Conf80 lock minimum).
 * Sniper buys never count toward the Multi Intel / smart-wallet count (see multi-intel).
 * Pipzo reads raw_events and public.tokens rows directly and is not changed.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { enqueueMintJobIfAbsent } from "@/lib/db/repo";
import { getDexSnapshots } from "@/lib/market";

export const SNIPER_ROLE = "sniper_source";
/** Conf80 locks need MC >= $11K, and "dust" is peak MC < $11K, so this gate lets no dust through by definition. */
export const SNIPER_PROMOTE_MCAP_USD = 11_000;
const RECHECK_BATCH = 300;
const DEX_BATCH = 30;

/** True when this wallet is a sniper_source. */
export async function isSniperSource(db: AppDb, wallet: string | null | undefined): Promise<boolean> {
  if (!wallet) return false;
  const rows = asRows<{ ok: boolean }>(await db.execute(sql`
    SELECT true AS ok FROM wallets WHERE address = ${wallet} AND role = ${SNIPER_ROLE} LIMIT 1`));
  return rows.length > 0;
}

/** True when some enabled wallet other than a sniper_source has bought this mint. */
async function otherEnabledBuyer(db: AppDb, mint: string): Promise<boolean> {
  const rows = asRows<{ ok: boolean }>(await db.execute(sql`
    SELECT true AS ok FROM raw_events r
    JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM ${SNIPER_ROLE}
    WHERE r.mint = ${mint} AND r.side = 'buy' AND NOT COALESCE(r.err, false)
    LIMIT 1`));
  return rows.length > 0;
}

export async function isSniperHeld(db: AppDb, mint: string): Promise<boolean> {
  const rows = asRows<{ sniper_hold: boolean }>(await db.execute(sql`SELECT sniper_hold FROM tokens WHERE mint = ${mint}`));
  return rows[0]?.sniper_hold === true;
}

/**
 * Called right after a new token row is inserted by wallet discovery.
 * Holds it when the discovering wallet is a sniper_source and no other enabled wallet has bought it.
 * Returns true when the token is held (caller must not enqueue enrich_t0).
 */
export async function holdIfSniperOnly(db: AppDb, mint: string, wallet: string | null | undefined): Promise<boolean> {
  if (!(await isSniperSource(db, wallet))) return false;
  if (await otherEnabledBuyer(db, mint)) return false;
  await db.execute(sql`UPDATE tokens SET sniper_hold = true, sniper_hold_at = now()
    WHERE mint = ${mint} AND status = 'seen' AND NOT sniper_hold AND sniper_promoted_at IS NULL`);
  return isSniperHeld(db, mint);
}

/** Promote one held token. Returns true when it was held and is now released to the normal pipeline. */
export async function promoteHeld(db: AppDb, mint: string, reason: "wallet" | "mcap"): Promise<boolean> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    UPDATE tokens SET sniper_hold = false, sniper_promoted_at = now(), sniper_promote_reason = ${reason}
    WHERE mint = ${mint} AND sniper_hold
    RETURNING mint`));
  if (!rows.length) return false;
  await enqueueMintJobIfAbsent(db, "enrich_t0", mint);
  return true;
}

/**
 * Called for every wallet trade on a token. If the token is held and this trade is a buy by an
 * enabled non-sniper wallet, promote it. Returns true while the token is still held (caller skips follow-ups).
 */
export async function onTradeForHeld(db: AppDb, mint: string, wallet: string | null | undefined, side: string): Promise<boolean> {
  if (!(await isSniperHeld(db, mint))) return false;
  if (side === "buy" && wallet) {
    const rows = asRows<{ ok: boolean }>(await db.execute(sql`
      SELECT true AS ok FROM wallets
      WHERE address = ${wallet} AND enabled AND role IS DISTINCT FROM ${SNIPER_ROLE} LIMIT 1`));
    if (rows.length) {
      await promoteHeld(db, mint, "wallet");
      return false;
    }
  }
  return true;
}

/** Promote held tokens that any other enabled non-sniper wallet has bought (catches buys that skipped discovery). */
async function promoteByWallet(db: AppDb): Promise<number> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    UPDATE tokens t SET sniper_hold = false, sniper_promoted_at = now(), sniper_promote_reason = 'wallet'
    WHERE t.sniper_hold AND EXISTS (
      SELECT 1 FROM raw_events r
      JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM ${SNIPER_ROLE}
      WHERE r.mint = t.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false))
    RETURNING t.mint`));
  for (const r of rows) await enqueueMintJobIfAbsent(db, "enrich_t0", r.mint);
  return rows.length;
}

/**
 * Cheap recheck of held tokens: oldest-checked first, up to RECHECK_BATCH per run, DexScreener batches of 30
 * (free, same source and cache Keel already uses; no Helius). Promotes when MC >= $11K.
 */
export async function runSniperHoldStep(
  db: AppDb,
  deadline = Date.now() + 15_000,
): Promise<{ checked: number; promotedMcap: number; promotedWallet: number; held: number }> {
  const promotedWallet = await promoteByWallet(db);
  let checked = 0;
  let promotedMcap = 0;
  const mints = asRows<{ mint: string }>(await db.execute(sql`
    SELECT mint FROM tokens WHERE sniper_hold
    ORDER BY sniper_hold_checked_at ASC NULLS FIRST, sniper_hold_at ASC NULLS FIRST
    LIMIT ${RECHECK_BATCH}`)).map((r) => r.mint);
  for (let i = 0; i < mints.length && Date.now() < deadline; i += DEX_BATCH) {
    const batch = mints.slice(i, i + DEX_BATCH);
    let snaps: Awaited<ReturnType<typeof getDexSnapshots>>;
    try {
      snaps = await getDexSnapshots(db, batch);
    } catch (error) {
      console.warn("[keel] sniper hold recheck skipped", error instanceof Error ? error.message.slice(0, 120) : "error");
      break;
    }
    for (const mint of batch) {
      const mc = snaps.get(mint)?.mcapUsd;
      const mcap = typeof mc === "number" && Number.isFinite(mc) && mc > 0 ? mc : null;
      await db.execute(sql`UPDATE tokens SET sniper_hold_checked_at = now(),
        sniper_hold_mcap_usd = COALESCE(${mcap}, sniper_hold_mcap_usd) WHERE mint = ${mint} AND sniper_hold`);
      checked += 1;
      if (mcap != null && mcap >= SNIPER_PROMOTE_MCAP_USD && (await promoteHeld(db, mint, "mcap"))) promotedMcap += 1;
    }
  }
  const held = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens WHERE sniper_hold`))[0]?.n ?? 0;
  return { checked, promotedMcap, promotedWallet, held: Number(held) };
}
