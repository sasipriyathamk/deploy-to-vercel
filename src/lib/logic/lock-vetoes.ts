/**
 * Token-only hard vetoes that block a new Conf80 lock.
 * Existing locks are never touched. Missing data never vetoes (fail open).
 *
 * RugCheck's score_normalised is 0–100 with *low* = safer (see score.ts).
 * A raw ">= 5" cutoff would block almost every scored token, so the severe
 * rug veto uses >= 70, matching the existing "bad rug" scoring band.
 */

export const BLOWOFF_AGE_MS = 60 * 60_000;
export const BLOWOFF_CHANGE_PCT = 500;
export const BLOWOFF_VOL_MC = 3;
export const LATE_RED_PCT = -30;
export const SEVERE_RUG_SCORE = 70;
/**
 * Insider veto = share of SUPPLY held by RugCheck's insider networks (Σ currentHolding / supply), not the
 * wallet count. graphInsidersDetected is a count of linked wallets (385, 9,665…): it grows with holder count,
 * so the old `count >= 80` blocked nearly every large token. The count now only feeds the small rug-score
 * penalty (score.ts, insider = -3).
 */
export const INSIDER_SUPPLY_VETO_PCT = 30;
/** Fallback when no supply share is known: block only if linked wallets are at least half of all holders. */
export const INSIDER_HOLDER_RATIO_VETO = 0.5;
/**
 * A token with this many RugCheck insider wallets (the old count veto) never locks on the 10-minute holder-data
 * timeout: it waits until its insider supply share is actually measured. Unblocking needs evidence, not a timeout.
 */
export const INSIDER_COUNT_NEEDS_SHARE = 80;
/** Kept for display/back-compat: the veto threshold is now a % of supply. */
export const INSIDER_VETO = INSIDER_SUPPLY_VETO_PCT;
export const TOP10_VETO_PCT = 50;

export type LockVetoInput = {
  now: Date;
  pairCreatedAt?: Date | null;
  firstSeenAt?: Date | null;
  priceChangeH1?: number | null;
  volH1?: number | null;
  mcapUsd?: number | null;
  rugcheckNormalised?: number | null;
  graphInsiders?: number | null;
  insiderSupplyPct?: number | null;
  totalHolders?: number | null;
  top10Pct?: number | null;
};

/** True = insiders control too much supply (or, with no supply data, an extreme share of holders). */
export function insiderVeto(input: Pick<LockVetoInput, "graphInsiders" | "insiderSupplyPct" | "totalHolders">): boolean {
  const share = finite(input.insiderSupplyPct);
  if (share != null) return share >= INSIDER_SUPPLY_VETO_PCT;
  const insiders = finite(input.graphInsiders);
  const holders = finite(input.totalHolders);
  return insiders != null && holders != null && holders > 0 && insiders / holders >= INSIDER_HOLDER_RATIO_VETO;
}

function finite(n: number | null | undefined): number | null {
  return n != null && Number.isFinite(n) ? n : null;
}

export function tokenAgeMs(input: Pick<LockVetoInput, "now" | "pairCreatedAt" | "firstSeenAt">): number | null {
  const born = input.pairCreatedAt ?? input.firstSeenAt ?? null;
  if (!born) return null;
  const ms = input.now.getTime() - born.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function conf80LockVeto(input: LockVetoInput): string | null {
  const age = tokenAgeMs(input);
  const change = finite(input.priceChangeH1);
  const vol = finite(input.volH1);
  const mc = finite(input.mcapUsd);
  const volMc = vol != null && mc != null && mc > 0 ? vol / mc : null;
  if (age != null && age < BLOWOFF_AGE_MS && ((change != null && change > BLOWOFF_CHANGE_PCT) || (volMc != null && volMc > BLOWOFF_VOL_MC))) {
    return "launch_blowoff";
  }
  if (change != null && change < LATE_RED_PCT) return "late_red_top";
  const rug = finite(input.rugcheckNormalised);
  const top10 = finite(input.top10Pct);
  if ((rug != null && rug >= SEVERE_RUG_SCORE) || insiderVeto(input) || (top10 != null && top10 >= TOP10_VETO_PCT)) {
    return "insider_concentration";
  }
  return null;
}

/**
 * SQL predicate (AND-ed into the Conf80 insert). True = allow lock. Every branch guards its NULLs (missing data
 * never vetoes); the outer COALESCE is a belt-and-braces guard so a NULL can never silently block a lock.
 */
export const CONF80_LOCK_VETO_SQL = `NOT COALESCE(
  (
    EXTRACT(EPOCH FROM (now() - COALESCE(t.pair_created_at, t.first_seen_at))) < 3600
    AND (
      (t.last_price_change_h1 IS NOT NULL AND t.last_price_change_h1 > 500)
      OR (t.last_vol_h1 IS NOT NULL AND t.last_mcap_usd IS NOT NULL AND t.last_mcap_usd > 0 AND t.last_vol_h1 / t.last_mcap_usd > 3)
    )
  )
  OR (t.last_price_change_h1 IS NOT NULL AND t.last_price_change_h1 < -30)
  OR (t.rugcheck_normalised IS NOT NULL AND t.rugcheck_normalised >= 70)
  OR (t.insider_supply_pct IS NOT NULL AND t.insider_supply_pct >= ${INSIDER_SUPPLY_VETO_PCT})
  OR (t.insider_supply_pct IS NULL AND t.rug_insiders IS NOT NULL AND t.total_holders IS NOT NULL AND t.total_holders > 0
      AND t.rug_insiders::float8 / t.total_holders >= ${INSIDER_HOLDER_RATIO_VETO})
  OR (t.top10_pct IS NOT NULL AND t.top10_pct >= 50)
, false)`;
