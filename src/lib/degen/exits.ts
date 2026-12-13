import type { Point } from "../desk/replay";
import { change } from "../desk/model";

// Compare on the same eligible first observation. Never assume a fill at
// the threshold, or let the baseline's first double end the runner's path.
export function splitExit(path: Point[], now: number) {
  const first = path[0],
    end = first.at + 120 * 60000;
  let last = first,
    peak = first.mc,
    partial: Point | null = null;
  const result = (status: string, closed = false) => ({
    status,
    partialAt: partial?.at ?? null,
    partialMc: partial?.mc ?? null,
    at: last.at,
    last: last.mc,
    stop: partial ? peak * 0.75 : first.mc * 0.7,
    gain: closed
      ? change(partial ? (partial.mc + last.mc) / 2 : last.mc, first.mc)
      : null,
  });
  for (const p of path) {
    if (p.at <= first.at) continue;
    if (p.at > Math.min(now, end)) break;
    if (p.at - last.at > 30 * 60000) return result("Sparse");
    last = p;
    if (!partial) {
      if (p.mc <= first.mc * 0.7) return result("Stop", true);
      if (p.mc >= 1.5 * first.mc) partial = p;
    }
    peak = Math.max(peak, p.mc);
    if (partial && p.mc <= peak * 0.75) return result("Trail", true);
  }
  if (Math.min(now, end) - last.at > 30 * 60000) return result("Sparse");
  if (now < end) return result(partial ? "Trailing" : "Open");
  return end - last.at <= 5 * 60000
    ? result("Time", true)
    : result("No closing quote");
}
