/**
 * Keelo rules. Pure functions only (no DB, no network) so every scenario is unit-tested.
 * Keelo is a PAPER trader: fills are simulated at the observed price with KEELO.slip slippage.
 *
 * Built from the CRY-52 matrix (52 in-band Keel Intel entries, 2 days of data):
 *  - Momentum is the only score that separates runners; it also flags the rugs, so stops matter more than filters.
 *  - Token age is the strongest extra factor: < 6h old holds both runners, 24h+ with momentum < 40 never hit 5x.
 *  - Flow under ~54 did better than high flow. Safety, smart money and KOL counts did not separate anything,
 *    so they are only used as hard floors for obvious danger (safety < 45, GMGN honeypot).
 *  - Tracked-wallet behaviour (who sold, who holds, buy size) is never an input.
 */

export const KEELO = {
  bankroll: 1_000,
  minSize: 10,
  maxSize: 75,
  /** Keel Intel band at entry (CRY-53). Outside it Keelo never buys. */
  bandMin: 11_000,
  bandMax: 600_000,
  /** Only Intel entries younger than this are looked at (older ones were already missed). */
  lookbackMin: 120,
  /** An A setup is bought straight away only while its Intel entry is this fresh. */
  immediateMaxAgeMin: 30,
  /** No immediate buy when the MC already ran this far above the Intel entry MC (wait instead). */
  chaseMaxX: 1.5,
  /** No immediate buy when the MC already fell this far below the Intel entry MC. */
  dumpMinX: 0.75,
  /** A price older than this is stale: no buy, no sell. */
  staleMs: 3 * 60_000,
  /** Watchlist */
  watchTtlMin: 180,
  pullback: 0.12,
  reclaim: 0.1,
  reclaimMaxX: 1.05,
  continuation: 0.2,
  continuationMaxX: 1.6,
  breakdownX: 0.6,
  /** Hard floors (obvious danger only). */
  safetyFloor: 45,
  minLiqUsd: 5_000,
  deadLiqUsd: 1_000,
  /** Exits, as multiples of Keelo's own fill price. */
  hardStopX: 0.65,
  tp1X: 1.55,
  tp1Frac: 0.4,
  tp2XBig: 2.5,
  tp2XSmall: 2.0,
  tp2Frac: 0.25,
  targetSmallMcX: 5,
  targetBigMcX: 3,
  targetBandUsd: 100_000,
  trailUnder2x: 0.3,
  trailOver2x: 0.35,
  breakevenX: 1.0,
  timeStopH: 12,
  timeStopBelowX: 1.2,
  /** No price at all for this long while holding = treated as a rug, closed at $0. */
  vanishMin: 45,
  /** Paper slippage applied to every fill (buys pay more, sells get less). */
  slip: 0.02,
  maxOpen: 20,
  /** Run spacing: a run starts only if the last one started at least this long ago. */
  minGapSec: 270,
} as const;

export type Tier = "A" | "B" | "C";

export type Candidate = {
  mint: string;
  entryAtMs: number;
  /** Frozen Keel Intel entry MC. */
  entryMcap: number | null;
  momentum: number | null;
  flow: number | null;
  safety: number | null;
  chg1h: number | null;
  /** Token age at the Intel entry, hours (pair created to entry). Null = unknown. */
  ageH: number | null;
  honeypot: boolean;
};

export type Market = {
  price: number | null;
  mcap: number | null;
  liq: number | null;
  /** epoch ms the price was observed */
  at: number | null;
};

export type Classified =
  | { tier: null; reason: string }
  | { tier: Tier; size: number; watchSize: number; hot: boolean; reason: string };

const r0 = (v: number) => Math.round(v);
const k = (v: number) => (v >= 1_000_000 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000)}K`);

/** Frozen setup grade from the Intel entry snapshot. Never looks at tracked-wallet behaviour. */
export function classify(c: Candidate): Classified {
  const mc = c.entryMcap;
  if (mc == null || !(mc > 0)) return { tier: null, reason: "no entry MC" };
  if (mc < KEELO.bandMin) return { tier: null, reason: `entry MC ${k(mc)} under $11K` };
  if (mc > KEELO.bandMax) return { tier: null, reason: `entry MC ${k(mc)} over $600K (log only)` };
  if (c.honeypot) return { tier: null, reason: "GMGN flags honeypot" };
  if (c.safety != null && c.safety < KEELO.safetyFloor) return { tier: null, reason: `safety ${r0(c.safety)} < ${KEELO.safetyFloor}` };
  const mo = c.momentum;
  const age = c.ageH;
  if (age != null && age >= 24 && (mo == null || mo < 40)) return { tier: null, reason: `old token (${r0(age)}h) with weak momentum ${mo == null ? "n/a" : r0(mo)}` };
  if (mo == null) return { tier: null, reason: "no momentum score" };

  const young = age != null && age < 6;
  const flowOk = c.flow == null || c.flow <= 54;
  if (mo >= 60 && young && mc <= 150_000 && flowOk) {
    // Huge 1h candle on a very young token = both runners and rugs looked like this: smaller size.
    const hot = (c.chg1h ?? 0) >= 300 && age! < 1;
    if (hot) return { tier: "A", size: 30, watchSize: 25, hot, reason: `A (hot): momentum ${r0(mo)}, ${age!.toFixed(1)}h old, 1h +${r0(c.chg1h!)}%, MC ${k(mc)}` };
    const best = mc < 100_000 && (c.flow == null || c.flow < 45);
    return { tier: "A", size: best ? 75 : 60, watchSize: 40, hot, reason: `A: momentum ${r0(mo)}, ${age!.toFixed(1)}h old, flow ${c.flow == null ? "n/a" : r0(c.flow)}, MC ${k(mc)}` };
  }
  if (mc >= 250_000) return { tier: "C", size: 10, watchSize: 10, hot: false, reason: `C: entry MC ${k(mc)} is already big` };
  if (mo >= 40 && (age == null || age < 24)) return { tier: "B", size: 25, watchSize: 25, hot: false, reason: `B: momentum ${r0(mo)}, ${age == null ? "age n/a" : `${age.toFixed(1)}h old`}, MC ${k(mc)}` };
  return { tier: "C", size: 10, watchSize: 10, hot: false, reason: `C: momentum ${r0(mo)}, ${age == null ? "age n/a" : `${r0(age)}h old`}, MC ${k(mc)}` };
}

export function isFresh(m: Market, nowMs: number): boolean {
  return m.price != null && m.price > 0 && m.at != null && nowMs - m.at <= KEELO.staleMs && m.at <= nowMs + 60_000;
}

/** Cash-limited size. Null = cannot afford the $10 minimum. */
export function affordable(size: number, cash: number): number | null {
  const s = Math.min(KEELO.maxSize, Math.max(KEELO.minSize, size), Math.floor(cash * 100) / 100);
  return s >= KEELO.minSize ? s : null;
}

export type FirstLook =
  | { action: "wait"; reason: string }
  | { action: "skip"; reason: string }
  | { action: "buy"; size: number; reason: string }
  | { action: "watch"; reason: string };

/** First evaluation of a new Intel entry. */
export function firstLook(c: Candidate, m: Market, nowMs: number): FirstLook {
  const g = classify(c);
  if (g.tier == null) return { action: "skip", reason: g.reason };
  if (!isFresh(m, nowMs)) return { action: "wait", reason: "no fresh price yet" };
  if (m.mcap != null && m.mcap > KEELO.bandMax) return { action: "skip", reason: `MC now ${k(m.mcap)}, above $600K` };
  if (m.liq != null && m.liq < KEELO.deadLiqUsd) return { action: "skip", reason: "liquidity gone" };
  if (m.mcap != null && m.mcap < KEELO.bandMin) return { action: "skip", reason: `MC now ${k(m.mcap)}, under $11K` };
  const x = m.mcap != null && c.entryMcap ? m.mcap / c.entryMcap : null;
  if (x != null && x < KEELO.breakdownX) return { action: "skip", reason: `already down ${r0((1 - x) * 100)}% since the Intel entry` };
  if (g.tier === "A") {
    const fresh = nowMs - c.entryAtMs <= KEELO.immediateMaxAgeMin * 60_000;
    const liqOk = m.liq == null || m.liq >= KEELO.minLiqUsd;
    if (!fresh) return { action: "watch", reason: `${g.reason}; seen ${r0((nowMs - c.entryAtMs) / 60_000)} min after entry, waiting for a clean entry` };
    if (x != null && x > KEELO.chaseMaxX) return { action: "watch", reason: `${g.reason}; already ${x.toFixed(2)}x since entry, not chasing` };
    if (x != null && x < KEELO.dumpMinX) return { action: "watch", reason: `${g.reason}; down ${r0((1 - x) * 100)}% since entry, waiting for a reclaim` };
    if (!liqOk) return { action: "watch", reason: `${g.reason}; liquidity under $5K` };
    return { action: "buy", size: g.size, reason: g.reason };
  }
  return { action: "watch", reason: g.reason };
}

export type WatchState = {
  tier: Tier;
  createdAtMs: number;
  refPrice: number;
  refLiq: number | null;
  low: number;
  /** price seen on the previous check (for the 2-check continuation rule) */
  lastPrice: number | null;
  watchSize: number;
};

export type WatchStep =
  | { action: "wait"; reason: string }
  | { action: "expire"; reason: string }
  | { action: "broke_down"; reason: string }
  | { action: "buy"; size: number; reason: string };

/**
 * Watchlist step. Two ways in, never a blind chase:
 *  - pullback + reclaim: price dipped 12%+ below the reference, then bounced 10%+ off that low while still within +5% of the reference;
 *  - confirmed continuation: price held 20%+ above the reference on two checks in a row, but is not more than +60% (no chasing a vertical candle).
 * Liquidity must be at least $5K and not drained below 70% of what it was when watching started.
 */
export function watchStep(w: WatchState, m: Market, nowMs: number): WatchStep {
  if (nowMs - w.createdAtMs >= KEELO.watchTtlMin * 60_000) return { action: "expire", reason: `no clean entry within ${KEELO.watchTtlMin / 60}h` };
  if (!isFresh(m, nowMs)) return { action: "wait", reason: "stale or missing price" };
  const p = m.price!;
  if (m.mcap != null && m.mcap > KEELO.bandMax) return { action: "expire", reason: "MC went above $600K" };
  if (p <= w.refPrice * KEELO.breakdownX) return { action: "broke_down", reason: `fell ${r0((1 - p / w.refPrice) * 100)}% below the watch price` };
  const low = Math.min(w.low, p);
  if (m.mcap != null && m.mcap < KEELO.bandMin) return { action: "wait", reason: "MC under $11K" };
  const liqOk = m.liq == null || (m.liq >= KEELO.minLiqUsd && (w.refLiq == null || m.liq >= w.refLiq * 0.7));
  if (!liqOk) return { action: "wait", reason: "liquidity too thin or draining" };
  const dipped = low <= w.refPrice * (1 - KEELO.pullback);
  if (dipped && p >= low * (1 + KEELO.reclaim) && p <= w.refPrice * KEELO.reclaimMaxX) {
    return { action: "buy", size: w.watchSize, reason: `pullback ${r0((1 - low / w.refPrice) * 100)}% then reclaim +${r0((p / low - 1) * 100)}% off the low` };
  }
  const contLo = w.refPrice * (1 + KEELO.continuation);
  const contHi = w.refPrice * KEELO.continuationMaxX;
  if (p >= contLo && p <= contHi && w.lastPrice != null && w.lastPrice >= contLo) {
    return { action: "buy", size: w.watchSize, reason: `held +${r0((p / w.refPrice - 1) * 100)}% above the watch price for 2 checks` };
  }
  if (p > contHi) return { action: "wait", reason: `ran +${r0((p / w.refPrice - 1) * 100)}% (too far to chase), waiting for a pullback` };
  if (dipped) return { action: "wait", reason: `dipped ${r0((1 - low / w.refPrice) * 100)}%, waiting for a 10% reclaim` };
  return { action: "wait", reason: "waiting for a 12% pullback + reclaim or 2 checks above +20%" };
}

export type PositionState = {
  entryPrice: number;
  entryMcap: number | null;
  targetX: number;
  qtyInitial: number;
  qtyOpen: number;
  peakPrice: number;
  tp1Done: boolean;
  tp2Done: boolean;
  openedAtMs: number;
  missingSinceMs: number | null;
};

export type SellKind = "tp1" | "tp2" | "target" | "stop" | "trail" | "time" | "rug";
export type Sell = { kind: SellKind; qty: number; price: number; reason: string };

export function targetFor(entryMcap: number | null): number {
  return entryMcap != null && entryMcap < KEELO.targetBandUsd ? KEELO.targetSmallMcX : KEELO.targetBigMcX;
}

export function tp2For(targetX: number): number {
  return targetX >= KEELO.targetSmallMcX ? KEELO.tp2XBig : KEELO.tp2XSmall;
}

/** The stop price right now: hard stop before the first take-profit, then a trailing stop that never goes below breakeven. */
export function stopPrice(p: Pick<PositionState, "entryPrice" | "peakPrice" | "tp1Done">): number {
  if (!p.tp1Done) return p.entryPrice * KEELO.hardStopX;
  const peakX = p.peakPrice / p.entryPrice;
  const trail = peakX >= 2 ? KEELO.trailOver2x : KEELO.trailUnder2x;
  return Math.max(p.entryPrice * KEELO.breakevenX, p.peakPrice * (1 - trail));
}

export type ExitResult = { sells: Sell[]; peakPrice: number; missingSinceMs: number | null; note: string };

/**
 * One exit check. Sells are returned in order; the caller fills them at `price` minus slippage.
 *  - price missing or stale: do nothing, except a position with no price for 45+ min is closed at $0 (rug).
 *  - liquidity under $1K: closed at $0 (rug; you could not sell into that pool).
 */
export function exitStep(p: PositionState, m: Market, nowMs: number, liqUsd: number | null): ExitResult {
  const priceSeen = m.price != null && m.price > 0;
  const fresh = isFresh(m, nowMs);
  if (!priceSeen || !fresh) {
    const since = p.missingSinceMs ?? nowMs;
    if (!priceSeen && nowMs - since >= KEELO.vanishMin * 60_000) {
      return { sells: [{ kind: "rug", qty: p.qtyOpen, price: 0, reason: `no price for ${r0((nowMs - since) / 60_000)} min, written off` }], peakPrice: p.peakPrice, missingSinceMs: since, note: "rug" };
    }
    return { sells: [], peakPrice: p.peakPrice, missingSinceMs: priceSeen ? p.missingSinceMs : since, note: priceSeen ? "stale price, no action" : "no price, no action" };
  }
  const price = m.price!;
  if (liqUsd != null && liqUsd < KEELO.deadLiqUsd) {
    return { sells: [{ kind: "rug", qty: p.qtyOpen, price: 0, reason: `liquidity $${r0(liqUsd)}, written off` }], peakPrice: Math.max(p.peakPrice, price), missingSinceMs: null, note: "rug" };
  }
  const peak = Math.max(p.peakPrice, price);
  const x = price / p.entryPrice;
  const sells: Sell[] = [];
  let open = p.qtyOpen;
  let tp1 = p.tp1Done;
  if (x >= p.targetX) {
    sells.push({ kind: "target", qty: open, price, reason: `${p.targetX}x target hit (${x.toFixed(2)}x)` });
    return { sells, peakPrice: peak, missingSinceMs: null, note: "target" };
  }
  if (!tp1 && x >= KEELO.tp1X) {
    const q = Math.min(open, p.qtyInitial * KEELO.tp1Frac);
    sells.push({ kind: "tp1", qty: q, price, reason: `+55% hit (${x.toFixed(2)}x): sold 40%` });
    open -= q;
    tp1 = true;
  }
  const tp2X = tp2For(p.targetX);
  if (tp1 && !p.tp2Done && x >= tp2X) {
    const q = Math.min(open, p.qtyInitial * KEELO.tp2Frac);
    sells.push({ kind: "tp2", qty: q, price, reason: `${tp2X}x hit: sold another 25%` });
    open -= q;
  }
  const stop = stopPrice({ entryPrice: p.entryPrice, peakPrice: peak, tp1Done: tp1 });
  if (open > 0 && price <= stop) {
    if (tp1) sells.push({ kind: "trail", qty: open, price, reason: `trailing stop: ${x.toFixed(2)}x, ${r0((1 - price / peak) * 100)}% off the ${(peak / p.entryPrice).toFixed(2)}x peak` });
    else sells.push({ kind: "stop", qty: open, price, reason: `hard stop: ${r0((x - 1) * 100)}%` });
    return { sells, peakPrice: peak, missingSinceMs: null, note: "stopped" };
  }
  if (open > 0 && !tp1 && nowMs - p.openedAtMs >= KEELO.timeStopH * 3_600_000 && x < KEELO.timeStopBelowX) {
    sells.push({ kind: "time", qty: open, price, reason: `${KEELO.timeStopH}h without reaching +55% (${x.toFixed(2)}x), freeing the cash` });
  }
  return { sells, peakPrice: peak, missingSinceMs: null, note: sells.length ? "sold" : "hold" };
}

/** Plain-words rule card for the page. Keep in sync with the constants above. */
export const RULES_TEXT: { h: string; lines: string[] }[] = [
  {
    h: "What it watches",
    lines: [
      "Every Keel Intel entry with entry MC between $11K and $600K, looked at within 2 hours of entering. Above $600K is log only and ignored.",
      "Paper money only. Starting bankroll $1,000. Every fill pays 2% slippage. One position per token, no re-entry after an exit.",
      "Runs about every 5 minutes (after the Keel pipeline crons, at most one run per 4.5 minutes).",
    ],
  },
  {
    h: "Entry grades (from the entry snapshot)",
    lines: [
      "A: momentum 60+, token under 6h old, entry MC up to $150K, flow 54 or lower. Bought right away if the entry is under 30 min old and price is between -25% and +50% of the entry MC. $75 when MC is under $100K and flow under 45, else $60.",
      "A (hot): same, but the 1h candle is +300% or more on a token under 1h old. These were both the runners and the rugs, so only $30.",
      "B: momentum 40+, under 24h old, entry MC under $250K. Goes on the watchlist, $25 when it triggers.",
      "C: everything else still in band (entry MC $250K+, or older tokens with momentum 40+). Watchlist only, $10.",
      "Skipped: token 24h+ old with momentum under 40, safety under 45, GMGN honeypot, no MC, liquidity gone, MC now under $11K, or already down 40%+ since the Intel entry.",
      "Smart money, KOL counts and buy/sell pressure are not used to buy (they did not predict winners). Tracked-wallet selling or holding is never used.",
    ],
  },
  {
    h: "Watchlist (no blind chasing)",
    lines: [
      "Buys on a pullback of 12%+ below the watch price followed by a 10% bounce off the low (while still within +5% of the watch price).",
      "Or on confirmed continuation: 20%+ above the watch price on two checks in a row, but never more than +60% above it.",
      "Needs $5K+ liquidity, not drained below 70% of where it started. Dropped after 3h, or if price falls 40% below the watch price.",
      "A setups that were late, already up 50%+, or down 25%+ also go here (buy size $40, hot $25).",
    ],
  },
  {
    h: "Exits",
    lines: [
      "Hard stop: -35% from the fill before the first take-profit.",
      "Take-profit 1: +55% sells 40% of the position (about 62% of the cost comes back). The stop then moves to breakeven or better.",
      "Take-profit 2: sells another 25% at 2.5x (entry MC under $100K) or 2x (entry MC $100K+).",
      "Final target: sell everything at 5x if Keelo's entry MC was under $100K, 3x if $100K or more.",
      "Trailing stop after take-profit 1: 30% off the peak while the peak is under 2x, 35% once the peak is 2x or more, never below breakeven. This is the WOLF21 fix (4.39x down to 0.69x).",
      "Time stop: 12h without reaching +55% and below 1.2x, sell to free the cash.",
      "Rug: no price for 45 min, or liquidity under $1K, is written off at $0. Stale prices (older than 3 min) never trigger a buy or sell.",
      "A token that crosses $600K after Keelo bought is still managed normally.",
    ],
  },
];
