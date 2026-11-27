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
export const INSIDER_VETO = 80;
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
  top10Pct?: number | null;
};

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
  const insiders = finite(input.graphInsiders);
  const top10 = finite(input.top10Pct);
  if ((rug != null && rug >= SEVERE_RUG_SCORE) || (insiders != null && insiders >= INSIDER_VETO) || (top10 != null && top10 >= TOP10_VETO_PCT)) {
    return "insider_concentration";
  }
  return null;
}

/** SQL predicate (AND-ed into the Conf80 insert). True = allow lock. */
export const CONF80_LOCK_VETO_SQL = `NOT (
  (
    EXTRACT(EPOCH FROM (now() - COALESCE(t.pair_created_at, t.first_seen_at))) < 3600
    AND (
      (t.last_price_change_h1 IS NOT NULL AND t.last_price_change_h1 > 500)
      OR (t.last_vol_h1 IS NOT NULL AND t.last_mcap_usd IS NOT NULL AND t.last_mcap_usd > 0 AND t.last_vol_h1 / t.last_mcap_usd > 3)
    )
  )
  OR (t.last_price_change_h1 IS NOT NULL AND t.last_price_change_h1 < -30)
  OR (t.rugcheck_normalised IS NOT NULL AND t.rugcheck_normalised >= 70)
  OR (t.rug_insiders IS NOT NULL AND t.rug_insiders >= 80)
  OR (t.top10_pct IS NOT NULL AND t.top10_pct >= 50)
)`;
