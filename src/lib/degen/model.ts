import { change, type N } from "../desk/model";
import { analyze, type Point } from "../desk/replay";

const minute = 60000;
export const windows = [5, 15, 30, 60, 120];
export type Entry = {
  at: number;
  first: N;
  lock: number;
  liq: N;
  confidence: N;
};
export function rank({ at, first, lock, liq, confidence }: Entry) {
  const delay =
    first != null && first > 0 && first <= at ? (at - first) / minute : null;
  const parts = [
    delay == null
      ? null
      : delay <= 15
        ? 40
        : delay <= 30
          ? 25
          : delay <= 60
            ? 10
            : 0,
    liq == null || liq <= 0
      ? null
      : liq >= 15000
        ? 25
        : liq >= 10000
          ? 20
          : liq >= 8000
            ? 15
            : 0,
    lock >= 11000 && lock < 80000
      ? lock < 20000
        ? 10
        : lock < 50000
          ? 20
          : 15
      : null,
    confidence == null || confidence < 80 || confidence > 100
      ? null
      : confidence >= 85
        ? 15
        : confidence >= 83
          ? 10
          : 5,
  ];
  const score = parts.includes(null)
    ? null
    : parts.reduce<number>((sum, x) => sum + (x ?? 0), 0);
  return { delay, parts, score };
}

// Start at the first observable quote, never select a better later fill.
export function paper(entry: Entry, path: Point[], now: number) {
  const first = path[0],
    { at, lock, liq } = entry;
  if (!first || first.at - at > 5 * minute)
    return now - at < 5 * minute ? "Waiting" : "No early sample";
  if (!liq || liq <= 0 || first.liq == null) return "No depth";
  if (first.mc < lock * 0.9 || first.mc > lock * 1.2 || first.liq < liq * 0.85)
    return "Outside limits";
  const end = first.at + 120 * minute;
  let cursor = first.at;
  for (const p of path) {
    if (p.at <= first.at) continue;
    if (p.at > Math.min(now, end)) break;
    if (p.at - cursor > 30 * minute) return "Sparse";
    cursor = p.at;
    if (p.mc >= 2 * first.mc) return "Target 2×";
    if (p.mc <= 0.7 * first.mc) return "Stop −30%";
  }
  return Math.min(now, end) - cursor > 30 * minute
    ? "Sparse"
    : now < end
      ? "Open"
      : "Neither";
}
export function observe(entry: Entry, samples: Point[], hit: N, now: number) {
  const { at, lock, liq } = entry;
  const path = samples
    .filter((p) => p.at > at && p.at <= now && p.mc >= 0)
    .sort((a, b) => a.at - b.at);
  const horizon = Math.min(now, at + 480 * minute);
  const e = analyze(at, lock, liq, path, horizon);
  const minutes =
    hit != null && hit >= at && hit <= now ? (hit - at) / minute : null;
  const elapsed = (now - at) / minute;
  const gaps: string[] = [];
  const ranking = rank(entry);
  ranking.parts.forEach((v, i) => {
    if (v == null)
      gaps.push(
        ["First seen", "Lock liquidity", "Lock cap", "Lock confidence"][i],
      );
  });
  if (!e) gaps.push("No follow-up");
  else {
    if (e.holes) gaps.push("Gap >30m");
    if (e.phase === "Data stale") gaps.push("Stale series");
    if (e.last.liq == null) gaps.push("Latest depth");
  }
  if (hit != null && minutes == null) gaps.push("Invalid hit time");
  const returns = windows.map((m) => {
    if (m > elapsed) return null;
    const p = path.findLast((p) => p.at <= at + m * minute);
    return p && at + m * minute - p.at <= Math.min(5, m / 2) * minute
      ? change(p.mc, lock)
      : null;
  });
  const missed = returns.filter(
    (v, i) => v == null && elapsed >= windows[i],
  ).length;
  if (missed)
    gaps.push(
      missed + " checkpoint" + (missed === 1 ? "" : "s") + " unavailable",
    );
  const outcome = paper(entry, path, now);
  if (outcome === "No early sample" || outcome === "No depth")
    gaps.push(outcome);
  const pattern =
    e?.phase === "Data stale"
      ? "Stale"
      : !e
        ? "Awaiting samples"
        : e.phase === "Exhausted" || (e.high.mc >= 2 * lock && e.dd <= -60)
          ? "Exhaustion"
          : e.reclaim &&
              e.last.mc >= lock &&
              (e.last.liq ?? 0) >= (liq ?? Infinity) &&
              !!liq
            ? "Recovery runner"
            : e.last.mc <= 0.5 * lock && (entry.confidence ?? 0) >= 85
              ? "Confidence trap"
              : minutes != null && minutes > 120 && minutes <= 480
                ? "Delayed runner"
                : minutes != null && minutes <= 30
                  ? "Early expansion"
                  : e.phase === "Breakout" && elapsed > 120
                    ? "Reactivation"
                    : e.phase;
  return {
    ...ranking,
    gaps,
    minutes,
    returns,
    outcome,
    pattern,
    elapsed,
    observations: path.length,
    firstQuote: path[0]?.mc ?? null,
    firstMinute: path.length ? (path[0].at - at) / minute : null,
    drawdown: e?.dd ?? null,
    seriesAt: e?.last.at ?? null,
    depth: change(e?.last.liq ?? null, liq),
  };
}
export const bands = ["90+", "80–89", "65–79", "<65", "Unscored"];
export function band(score: N) {
  return bands[
    score == null ? 4 : score >= 90 ? 0 : score >= 80 ? 1 : score >= 65 ? 2 : 3
  ];
}
