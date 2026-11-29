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
  /** tokens with an entry MC and a gain figure; the denominator of the win rate */ scored: number;
  wins: number;
  winRate: number | null;
  dead: number;
  avgGain: number | null;
  medGain: number | null;
  avgPeak: number | null;
  medPeak: number | null;
  hit2x: number;
};

/** A token is a win when its current MC is above its entry MC. Dead or unpriced tokens are losses. */
export function statBlock(cards: IntelCard[]): IntelStatBlock {
  const gains: number[] = [];
  const peaks: number[] = [];
  let wins = 0;
  let hit2x = 0;
  let dead = 0;
  for (const c of cards) {
    if (c.d) dead += 1;
    const g = gainPct(c.e, c.c, c.d);
    const p = peakGainPct(c.e, c.pk, c.c);
    if (g == null || p == null) continue;
    gains.push(g);
    peaks.push(p);
    if (g > 0) wins += 1;
    if (p >= 100) hit2x += 1;
  }
  const scored = gains.length;
  return {
    total: cards.length,
    scored,
    wins,
    winRate: scored ? (wins / scored) * 100 : null,
    dead,
    avgGain: mean(gains),
    medGain: median(gains),
    avgPeak: mean(peaks),
    medPeak: median(peaks),
    hit2x,
  };
}

export type IntelStats = { all: IntelStatBlock; h24: IntelStatBlock; today: IntelStatBlock };

/** IST has no DST: midnight is a fixed +05:30 offset. */
export function istMidnightMs(nowMs: number): number {
  const off = 5.5 * 3_600_000;
  return Math.floor((nowMs + off) / 86_400_000) * 86_400_000 - off;
}

export function intelStats(cards: IntelCard[], nowMs: number): IntelStats {
  const day = nowMs - 24 * 3_600_000;
  const midnight = istMidnightMs(nowMs);
  return {
    all: statBlock(cards),
    h24: statBlock(cards.filter((c) => c.at >= day)),
    today: statBlock(cards.filter((c) => c.at >= midnight)),
  };
}

export const DEAD_LIQ_USD = 500;
export function isDead(cur: number | null, liq: number | null): boolean {
  return cur == null || !(cur > 0) || (liq != null && liq < DEAD_LIQ_USD);
}
