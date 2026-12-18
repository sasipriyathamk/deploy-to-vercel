import { splitExit } from "./exits";
import { growthPattern } from "./patterns";
import { signals } from "./signals";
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
  const skipped = (outcome: string) => ({ outcome, trade: null });
  if (!first || first.at - at > 5 * minute)
    return skipped(now - at < 5 * minute ? "Waiting" : "No early sample");
  if (!liq || liq <= 0 || first.liq == null) return skipped("No depth");
  if (first.mc < lock * 0.9 || first.mc > lock * 1.2 || first.liq < liq * 0.85)
    return skipped("Outside limits");
  const end = first.at + 120 * minute;
  let cursor = first,
    high = first.mc,
    low = first.mc,
    worst = 0;
  const finish = (outcome: string) => ({
    outcome,
    trade: {
      entry: first.mc,
      at: first.at,
      source: first.source,
      target: first.mc * 2,
      stop: first.mc * 0.7,
      last: cursor.mc,
      lastAt: cursor.at,
      high,
      low,
      worst,
      observedReturn: change(cursor.mc, first.mc),
    },
  });
  for (const p of path) {
    if (p.at <= first.at) continue;
    if (p.at > Math.min(now, end)) break;
    if (p.at - cursor.at > 30 * minute) return finish("Sparse");
    cursor = p;
    high = Math.max(high, p.mc);
    low = Math.min(low, p.mc);
    worst = Math.min(worst, change(p.mc, high)!);
    if (p.mc >= 2 * first.mc) return finish("Target 2×");
    if (p.mc <= 0.7 * first.mc) return finish("Stop −30%");
  }
  return finish(
    Math.min(now, end) - cursor.at > 30 * minute
      ? "Sparse"
      : now < end
        ? "Open"
        : "Neither",
  );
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
  const checkpoints = windows.map((m) => {
    if (m > elapsed) return { status: "Pending", value: null, sample: null };
    const due = at + m * minute;
    const p = path.findLast((p) => p.at <= due);
    if (!p) return { status: "No quote", value: null, sample: null };
    const fresh = due - p.at <= Math.min(5, m / 2) * minute;
    return { status: fresh ? "Recorded" : "Stale", value: fresh ? change(p.mc, lock) : null,
      sample: { at: p.at, source: p.source, mc: p.mc } };
  });
  const returns = checkpoints.map(c => c.value);
  const missed = returns.filter(
    (v, i) => v == null && elapsed >= windows[i],
  ).length;
  if (missed)
    gaps.push(
      missed + " checkpoint" + (missed === 1 ? "" : "s") + " unavailable",
    );
  const { outcome, trade } = paper(entry, path, now);
  const checks = [
    ...ranking.parts.map((v) => v != null),
    !!e,
    e != null && !e.holes && e.phase !== "Data stale",
    e?.last.liq != null,
    ...returns.flatMap((v, i) => (elapsed >= windows[i] ? [v != null] : [])),
  ];
  if (elapsed >= 5)
    checks.push(outcome !== "No early sample" && outcome !== "No depth");
  const quality = Math.round(
    (100 * checks.filter(Boolean).length) / checks.length,
  );
  const live = signals(entry, path, now);
  if (outcome === "No early sample" || outcome === "No depth")
    gaps.push(outcome);
  const growth = growthPattern(entry, path, now);
  const missedDouble =
    minutes != null && hit != null && (!path.length || hit < path[0].at);
  const pattern =
    e?.phase === "Data stale"
      ? "Stale"
      : !e
        ? "Awaiting samples"
        : growth === "Liquidity recovery"
          ? growth
          : e.phase === "Exhausted" || (e.high.mc >= 2 * lock && e.dd <= -60)
            ? "Exhaustion"
            : live.reactivation
              ? "Volume reactivation"
              : growth === "Sustained growth" &&
                  !(minutes != null && minutes <= 30)
                ? growth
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
                        : e.phase;
  return {
    ...ranking,
    missedDouble,
    split: trade ? splitExit(path, now) : null,
    baselineGain:
      trade &&
      (outcome === "Target 2×" ||
        outcome === "Stop −30%" ||
        (outcome === "Neither" && trade.lastAt >= trade.at + 115 * minute))
        ? trade.observedReturn
        : null,
    ...live,
    quality,
    trade,
    sources: [...new Set(path.map((p) => p.source))],
    gaps,
    minutes,
    checkpoints,
    returns,
    outcome,
    pattern,
    elapsed,
    observations: path.length,
    firstQuote: path[0]?.mc ?? null,
    firstMinute: path.length ? (path[0].at - at) / minute : null,
    pathSummary: e
      ? {
          mc: e.last.mc,
          peak: e.high.mc,
          low: e.low.mc,
          breach: e.breach?.at ?? null,
          reclaim: e.reclaim?.at ?? null,
        }
      : null,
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
