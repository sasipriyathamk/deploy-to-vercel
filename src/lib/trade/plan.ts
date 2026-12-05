/**
 * Tradeable / Skip label and exit levels for a Conf80 lock. Label only: nothing here blocks, skips or scores a lock.
 * Rules come from the lock research (/workspace/keel-review/trade): 206 locks before the 5 Dec wipe and 136 after.
 *  - Tradeable: fresh launch (token age at the lock under FRESH_HOURS) AND entry MC under $50k AND entry momentum >= 60.
 *  - Skip: not a fresh launch AND entry MC >= $50k, or a revival (30+ days old) at any MC.
 *  - Exits, set at the lock: take half at 1.5x, stop at -40% from the lock, trail 30% off the post-lock peak once the
 *    peak has been above the lock, plus a 3h time marker.
 */
import type { Archetype } from "@/lib/logic/lifecycle";

export const TRADE_RULES = {
  maxEntryMcap: 50_000,
  minMomentum: 60,
  takeHalfX: 1.5,
  stopPct: 40,
  trailPct: 30,
  timeMarkerHours: 3,
  /** Exit alerts are only watched this long after the lock (the research simulation closed positions at 6h). */
  watchHours: 6,
  /** The cur-based exits (stop, trail) are skipped when the last price is older than this. */
  maxPriceAgeMin: 45,
} as const;

/** Share of research locks matching the Tradeable rule that reached 1.5x before -50%. */
export const BASE_RATE_NOTE = "Research: 54% (pre-wipe) and 32% (post-wipe) of matching locks reached 1.5x before -50%. High risk: most also died.";

export type TradeTag = "tradeable" | "skip" | "none";
export type ExitKind = "take_half" | "stop" | "trail" | "time_3h";
export const EXIT_KINDS: ExitKind[] = ["take_half", "stop", "trail", "time_3h"];
export const EXIT_LABEL: Record<ExitKind, string> = {
  take_half: "1.5x · take half",
  stop: "-40% · stop",
  trail: "30% off peak · trail exit",
  time_3h: "3h since lock",
};

export type TradeInput = { entryMcap: number | null; momentum: number | null; archetype: Archetype };
export type ExitLevels = { entry: number; takeHalf: number; stop: number; trailPct: number };
export type TradeVerdict = { tag: TradeTag; reason: string; levels: ExitLevels | null };

export function exitLevels(entry: number): ExitLevels {
  return {
    entry,
    takeHalf: entry * TRADE_RULES.takeHalfX,
    stop: entry * (1 - TRADE_RULES.stopPct / 100),
    trailPct: TRADE_RULES.trailPct,
  };
}

/** Trail exit price off the post-lock peak. Null until the peak has been above the lock. */
export function trailPrice(entry: number, peak: number | null): number | null {
  if (peak == null || !(peak > entry)) return null;
  return peak * (1 - TRADE_RULES.trailPct / 100);
}

export function classifyTrade(input: TradeInput): TradeVerdict {
  const { entryMcap: e, momentum: m, archetype: a } = input;
  const valid = e != null && Number.isFinite(e) && e > 0;
  if (a === "fresh" && valid && e < TRADE_RULES.maxEntryMcap && m != null && m >= TRADE_RULES.minMomentum) {
    return { tag: "tradeable", reason: `Fresh launch, entry MC under $50k, momentum ${Math.round(m)}`, levels: exitLevels(e) };
  }
  if (a === "revival") return { tag: "skip", reason: "Revival (30+ days old)", levels: null };
  if (a === "young" && valid && e >= TRADE_RULES.maxEntryMcap) {
    return { tag: "skip", reason: "Not a fresh launch and entry MC $50k or more", levels: null };
  }
  return { tag: "none", reason: "", levels: null };
}

export type ExitEvent = { kind: ExitKind; levelMcap: number | null; note: string };

export type ExitState = {
  entry: number;
  cur: number | null;
  /** Highest MC since the lock (candle highs and samples). */
  peak: number | null;
  lockedAt: Date;
  now: Date;
  /** Last price is recent enough to act on for the cur-based exits. */
  priceFresh: boolean;
  /** Kinds already stored for this lock. */
  fired: ReadonlySet<ExitKind>;
};

const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(0)}`);

/**
 * Which exit alerts are newly true. Uses the stored peak (so a spike between two samples still counts for 1.5x) and the
 * current MC (so a dip between samples that recovered is not seen: no trough is stored). When 1.5x and the stop/trail are
 * both true at the first look, all fire: the order inside the gap is unknown. After a stop or trail exit, a later 1.5x does not alert.
 */
export function evaluateExits(s: ExitState): ExitEvent[] {
  const ageMs = s.now.getTime() - s.lockedAt.getTime();
  if (!(s.entry > 0) || ageMs < 0 || ageMs > TRADE_RULES.watchHours * 3_600_000) return [];
  const lv = exitLevels(s.entry);
  const cur = s.cur != null && s.cur > 0 ? s.cur : null;
  const peak = Math.max(s.peak ?? 0, cur ?? 0) || null;
  const out: ExitEvent[] = [];
  const exitedBefore = s.fired.has("stop") || s.fired.has("trail");
  const stopNow = !s.fired.has("stop") && s.priceFresh && cur != null && cur <= lv.stop;
  const tp = trailPrice(s.entry, peak);
  const trailNow = !s.fired.has("trail") && s.priceFresh && cur != null && tp != null && cur <= tp;
  if (!s.fired.has("take_half") && !exitedBefore && peak != null && peak >= lv.takeHalf) {
    out.push({ kind: "take_half", levelMcap: lv.takeHalf, note: `Hit 1.5x (${usd(lv.takeHalf)}), peak ${usd(peak)}. Take half.` });
  }
  if (stopNow) out.push({ kind: "stop", levelMcap: lv.stop, note: `Down 40% from the lock (stop ${usd(lv.stop)}), now ${usd(cur!)}.` });
  if (trailNow) out.push({ kind: "trail", levelMcap: tp, note: `30% off the post-lock peak ${usd(peak!)} (trail ${usd(tp!)}), now ${usd(cur!)}.` });
  if (!s.fired.has("time_3h") && ageMs >= TRADE_RULES.timeMarkerHours * 3_600_000) {
    const x = cur != null ? `${(cur / s.entry).toFixed(2)}x` : "unknown";
    out.push({ kind: "time_3h", levelMcap: null, note: `3h since the lock. Now ${x} of lock${peak ? `, peak ${(peak / s.entry).toFixed(2)}x` : ""}.` });
  }
  return out;
}
