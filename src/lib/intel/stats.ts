import type { IntelCard } from "./types";

/** Gain in % of `cur` over `entry`. A dead token (no price, or a drained pool) is a total loss; no entry MC means no gain figure. */
export function gainPct(entry: number | null, cur: number | null, dead: boolean): number | null {
  if (entry == null || !(entry > 0)) return null;
  if (dead) return -100;
  if (cur == null || !(cur > 0)) return null;
  return (cur / entry - 1) * 100;
}

/** Peak gain in %, never below the entry (the peak includes the entry price itself) and never below the current gain. */
export function peakGainPct(entry: number | null, peak: number | null, cur: number | null): number | null {
  if (entry == null || !(entry > 0)) return null;
  const best = Math.max(entry, peak ?? 0, cur ?? 0);
  return (best / entry - 1) * 100;
}

/** Keel win-rate outcome for one token, measured from the frozen entry MC. */
export type WinRateOutcome = "win" | "loss" | "pending" | "unscored";

/** Current MC at or below this multiple of entry (−85% or worse) is a loss if the token never hit 2×. */
export const WIN_RATE_LOSS_X = 0.15;

/**
 * A token is a win once its peak MC *since entry* has reached 2× the entry MC. That win is sticky:
 * a later dump or rug does not turn it into a loss, even if it later climbs back.
 * Tokens still being watched that have not hit 2× stay pending, unless current MC is at or
 * below 0.15× entry (−85% or worse), in which case they count as a loss. If such a token later
 * hits 2× after entry, it flips to a sticky win. Dead / stopped-watching without a 2× is a loss.
 * No entry MC cannot be scored.
 */
export function winRateOutcome(args: {
  entry: number | null;
  peak: number | null;
  current: number | null;
  stopped: boolean;
  hit2x?: boolean;
}): WinRateOutcome {
  if (args.entry == null || !(args.entry > 0)) return "unscored";
  const p = peakGainPct(args.entry, args.peak, args.current);
  if (args.hit2x || (p != null && p >= 100)) return "win";
  if (args.current != null && args.current <= args.entry * WIN_RATE_LOSS_X) return "loss";
  if (!args.stopped) return "pending";
  return "loss";
}


/** Drop from the peak MC to now, in % (0 or negative). Peak is never below entry or now. Null without an entry MC or a current MC. */
export function drawdownPct(entry: number | null, peak: number | null, cur: number | null, dead = false): number | null {
  if (entry == null || !(entry > 0)) return null;
  if (dead) return -100;
  if (cur == null || !(cur > 0)) return null;
  const top = Math.max(entry, peak ?? 0, cur);
  return (cur / top - 1) * 100;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

export function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

export type IntelStatBlock = {
  total: number;
  observed2xPct: number | null;
  /** resolved tokens (hit 2×, or stopped watching without a 2×); the denominator of the win rate */ scored: number;
  wins: number;
  winRate: number | null;
  dead: number;
  avgGain: number | null;
  medGain: number | null;
  avgPeak: number | null;
  medPeak: number | null;
  hit2x: number;
  measured: number;
  /** share of tokens with a measurable after-entry peak that reached 2x the entry MC */ rate2x: number | null;
  /** entries whose entry numbers are reconstructed from the nearest stored sample */ approx: number;
  /** entries whose current MC was last observed more than STALE_MS ago (and are not dead) */ stale: number;
};

/** A current MC older than this is flagged stale. The token still counts, at its last known MC. */
export const STALE_MS = 60 * 60_000;

/**
 * WIN RATE = tokens that hit 2× the entry MC after entry / tokens that have resolved
 * (hit 2×, or Keel has stopped watching them without a 2×). The 2× win is sticky: a later
 * dump or rug does not undo it. Still-watched tokens that have not hit 2× are left out of
 * the denominator. Hit 2x counts any token whose after-entry peak reached 2×, including
 * those still being watched. Entries above the $600K cap (card.lo) are log only: they are
 * in no count at all, whatever block they are passed to.
 */
export function statBlock(all: IntelCard[], nowMs: number = Date.now()): IntelStatBlock {
  const cards = all.filter((c) => !c.lo);
  const gains: number[] = [];
  const peaks: number[] = [];
  let wins = 0;
  let scored = 0;
  let measured = 0;
  let hit2x = 0;
  let dead = 0;
  let approx = 0;
  let stale = 0;
  for (const c of cards) {
    if (c.d) dead += 1;
    if (c.ap) approx += 1;
    if (!c.d && c.ob != null && nowMs - c.ob > STALE_MS) stale += 1;
    const outcome = winRateOutcome({ entry: c.e, peak: c.pk, current: c.c, stopped: c.d });
    const g = gainPct(c.e, c.c, c.d);
    const p = peakGainPct(c.e, c.pk, c.c);
    if (g != null && p != null) {
      gains.push(g);
      peaks.push(p);
      measured += 1;
    } else if (p != null && p >= 100) {
      peaks.push(p);
      measured += 1;
    }
    if (p != null && p >= 100) hit2x += 1;
    if (outcome === "win" || outcome === "loss") {
      scored += 1;
      if (outcome === "win") wins += 1;
    }
  }
  return {
    total: cards.length,
    observed2xPct: cards.length ? (hit2x / cards.length) * 100 : null,
    scored,
    wins,
    winRate: scored ? (wins / scored) * 100 : null,
    dead,
    avgGain: mean(gains),
    medGain: median(gains),
    avgPeak: mean(peaks),
    medPeak: median(peaks),
    hit2x,
    measured,
    rate2x: measured ? (hit2x / measured) * 100 : null,
    approx,
    stale,
  };
}

export type IntelStats = { all: IntelStatBlock; h24: IntelStatBlock; today: IntelStatBlock; /** entries above the $600K cap: logged, not counted */ logOnly: number };

/** IST has no DST: midnight is a fixed +05:30 offset. */
export function istMidnightMs(nowMs: number): number {
  const off = 5.5 * 3_600_000;
  return Math.floor((nowMs + off) / 86_400_000) * 86_400_000 - off;
}

export function intelStats(cards: IntelCard[], nowMs: number): IntelStats {
  const day = nowMs - 24 * 3_600_000;
  const midnight = istMidnightMs(nowMs);
  return {
    all: statBlock(cards, nowMs),
    h24: statBlock(cards.filter((c) => c.at >= day), nowMs),
    today: statBlock(cards.filter((c) => c.at >= midnight), nowMs),
    logOnly: cards.filter((c) => c.lo).length,
  };
}

export const DEAD_LIQ_USD = 500;
export function isDead(cur: number | null, liq: number | null): boolean {
  return cur == null || !(cur > 0) || (liq != null && liq < DEAD_LIQ_USD);
}

