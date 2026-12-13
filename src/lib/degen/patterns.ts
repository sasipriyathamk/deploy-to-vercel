import type { Point } from "../desk/replay";
import type { Entry } from "./model";

export function growthPattern(entry: Entry, path: Point[], now: number) {
  const last = path.at(-1);
  if (
    !last ||
    now - last.at > 15 * 60000 ||
    !entry.liq ||
    entry.liq <= 0 ||
    last.liq == null
  )
    return null;
  const recent = path.filter((p) => last.at - p.at <= 60 * 60000);
  const low = recent.reduce((a, b) => (a.mc <= b.mc ? a : b));
  const sinceLow = recent.filter((p) => p.at >= low.at);
  const continuous = (a: Point[]) =>
    a.every((p, i) => i === 0 || p.at - a[i - 1].at <= 30 * 60000);
  if (
    low.mc > 0 &&
    low.mc < entry.lock * 0.8 &&
    low.liq != null &&
    low.liq > 0 &&
    last.at - low.at >= 5 * 60000 &&
    last.mc >= entry.lock * 0.9 &&
    last.mc >= low.mc * 1.25 &&
    last.liq >= entry.liq &&
    last.liq >= low.liq * 1.15 &&
    continuous(sinceLow)
  )
    return "Liquidity recovery";
  const start = recent.findLast((p) => last.at - p.at >= 25 * 60000);
  if (
    !start ||
    start.mc <= 0 ||
    start.liq == null ||
    start.liq <= 0 ||
    last.at - entry.at < 30 * 60000
  )
    return null;
  const segment = recent.filter((p) => p.at >= start.at);
  const mid = segment.find(
    (p) =>
      p.at - start.at >= 8 * 60000 &&
      last.at - p.at >= 8 * 60000 &&
      p.mc > start.mc &&
      p.mc <= last.mc * 1.1,
  );
  if (
    mid &&
    continuous(segment) &&
    last.mc >= entry.lock * 1.2 &&
    last.mc >= start.mc * 1.15 &&
    last.liq >= start.liq * 1.1 &&
    last.liq >= entry.liq &&
    last.mc >= Math.max(...segment.map((p) => p.mc)) * 0.9
  )
    return "Sustained growth";
  return null;
}
