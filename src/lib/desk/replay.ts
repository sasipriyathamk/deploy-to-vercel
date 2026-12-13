import { change, type N } from "./model";
export type Point = {
  at: number;
  mc: number;
  liq: N;
  source: string;
  pace?: N;
  share?: N;
  volume5?: N;
  trades5?: N;
};
const minute = 60000,
  gap = 30 * minute;
export function analyze(
  at: number,
  lock: N,
  liq: N,
  path: Point[],
  now: number,
) {
  const points = path
    .filter((p) => p.at >= at && p.at <= now && p.mc >= 0)
    .sort((a, b) => a.at - b.at);
  const last = points.at(-1);
  if (!lock || lock <= 0 || !last) return null;
  const floor = lock * 0.8;
  let high: Point = { at, mc: lock, liq, source: "lock" },
    low = high,
    breach: Point | undefined,
    reclaim: Point | undefined,
    episode: Point | undefined,
    reclaimedEpisode = false,
    held: N = null,
    weak: N = null,
    previous = at,
    holes = 0;
  for (const p of points) {
    const interrupted = p.at - previous > gap;
    if (interrupted) {
      held = weak = null;
      holes++;
    }
    previous = p.at;
    if (p.mc > high.mc) high = p;
    if (p.mc < low.mc) low = p;
    if (p.mc < floor) {
      breach ??= p;
      if (!episode || reclaimedEpisode || p.mc < episode.mc) episode = p;
      reclaimedEpisode = false;
    }
    if (episode && p.mc >= lock) {
      reclaimedEpisode = true;
      reclaim ??= p;
      held ??= p.at;
    } else held = null;
    if (
      high.mc >= 2 * lock &&
      p.mc <= 0.6 * lock &&
      p.mc <= 0.25 * high.mc &&
      liq &&
      p.liq != null &&
      p.liq <= liq * 0.6
    )
      weak ??= p.at;
    else weak = null;
  }
  const prior = points
    .filter(
      (p) =>
        p.source === last.source &&
        Math.abs(last.at - p.at - gap) <= 10 * minute,
    )
    .sort(
      (a, b) => Math.abs(last.at - a.at - gap) - Math.abs(last.at - b.at - gap),
    )[0];
  const delta = change(last.mc, prior?.mc ?? null),
    depth = change(last.liq, prior?.liq ?? null),
    dd = change(last.mc, high.mc)!,
    ratio = last.mc / lock;
  const phase =
    now - last.at > gap
      ? "Data stale"
      : weak !== null && last.at - weak >= 2 * gap
        ? "Exhausted"
        : high.mc >= 1.5 * lock &&
            dd <= -35 &&
            delta !== null &&
            delta <= -10 &&
            ((depth !== null && depth <= -5) || (last.pace ?? 1) < 0.8)
          ? "Cooling"
          : episode &&
              ratio >= 0.8 &&
              ratio < 1.2 &&
              last.mc >= 1.25 * episode.mc &&
              delta !== null &&
              delta > 0 &&
              liq &&
              last.liq != null &&
              last.liq >= 0.9 * liq &&
              depth !== null &&
              depth >= 5
            ? "Recovery watch"
            : ratio >= 1.2 &&
                last.mc >= 0.9 * high.mc &&
                delta !== null &&
                delta >= 20 - 1e-9 &&
                (last.pace ?? 0) >= 1.5 &&
                (last.share ?? 0) >= 0.55
              ? "Breakout"
              : held !== null && last.at - held >= 10 * minute
                ? "Reclaimed"
                : ratio < 0.8
                  ? "Below floor"
                  : last.mc <= high.mc * 0.8
                    ? "Pullback"
                    : ratio >= 1.1
                      ? "Advancing"
                      : "Base range";
  return {
    phase,
    high,
    low,
    floor,
    breach: breach ?? null,
    reclaim: reclaim ?? null,
    last,
    dd,
    delta,
    depth,
    prior: prior ?? null,
    holes,
    count: points.length,
  };
}
export type Evidence = ReturnType<typeof analyze>;
// Fixed decision clock. A gap before resolution censors the outcome permanently.
export function replay(
  at: number,
  lock: N,
  liq: N,
  path: Point[],
  now: number,
) {
  const decision = at + 120 * minute,
    end = decision + 360 * minute;
  if (now < decision)
    return {
      phase: "Pending",
      result: "Pending",
      double: "Pending",
      base: null,
    };
  const e = analyze(at, lock, liq, path, decision);
  if (!e || e.phase === "Data stale" || !e.last.mc)
    return {
      phase: "Data stale",
      result: "Unobserved",
      double: "Unobserved",
      base: null,
    };
  const base = e.last.mc;
  let cursor = e.last.at,
    result = "",
    double = "";
  for (const p of path
    .filter((p) => p.at > decision && p.at <= Math.min(now, end) && p.mc >= 0)
    .sort((a, b) => a.at - b.at)) {
    if (p.at - cursor > gap) {
      result ||= "Sparse";
      double ||= "Sparse";
      break;
    }
    cursor = p.at;
    if (p.mc >= 1.5 * base) result ||= "+50%";
    if (p.mc <= 0.7 * base) result ||= "−30%";
    if (p.mc >= 2 * base) double = "Yes";
  }
  const sparse = Math.min(now, end) - cursor > gap;
  const open = sparse ? "Sparse" : now < end ? "Pending" : null;
  return {
    phase: e.phase,
    result: result || open || "Neither",
    double: double || open || "No",
    base,
  };
}
