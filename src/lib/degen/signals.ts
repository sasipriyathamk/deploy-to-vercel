import type { Point } from "../desk/replay";
import type { Entry } from "./model";
import type { N } from "../desk/model";

// Context is evaluated at the latest observed time and never feeds V0.
export function signals(
  entry: Entry,
  path: Point[],
  now: number,
): {
  confirmation: N;
  risk: string;
  reasons: string[];
  signalAt: N;
  inputs: string[];
} {
  const last = path.at(-1);
  const unknown = {
    confirmation: null,
    risk: "Unknown",
    reasons: ["No sample in 15m"],
    signalAt: null,
    inputs: [] as string[],
  };
  if (!last || now - last.at > 900000) return unknown;
  const depth =
    entry.liq && entry.liq > 0 && last.liq != null && last.liq >= 0
      ? last.liq / entry.liq
      : null;
  const recent = path.filter((p) => last.at - p.at <= 15 * 60000);
  const prior = recent.findLast((p) => last.at - p.at >= 5 * 60000 && p.mc > 0);
  const flow = recent.findLast(
    (p) => last.at - p.at <= 300000 && p.pace != null && p.share != null,
  );
  const move = prior ? last.mc / prior.mc : null;
  const peak = path.reduce((h, p) => Math.max(h, p.mc), entry.lock);
  const reasons: string[] = [];
  if (last.mc < entry.lock * 0.8) reasons.push("Below 80% of lock");
  if (last.mc <= peak * 0.6) reasons.push("Down ≥40% from peak");
  if (depth != null && depth < 0.7) reasons.push("Depth below 70%");
  if (flow?.share != null && flow.share < 0.4)
    reasons.push("Buy share below 40%");
  const high = reasons.length > 0;
  if (!high) {
    if (last.mc <= peak * 0.8) reasons.push("Down ≥20% from peak");
    if (depth != null && depth < 0.9) reasons.push("Depth below 90%");
    if (move != null && move < 0.9) reasons.push("MC down >10%");
  }
  const values: N[] = [depth, move, flow?.pace ?? null, flow?.share ?? null];
  const labels = ["Depth vs lock", "MC vs prior", "Volume pace", "Buy share"];
  const limits = [1, 1.05, 1.5, 0.55];
  const inputs = values.map(
    (v, i) =>
      labels[i] +
      " " +
      (v == null
        ? "unavailable"
        : i === 3
          ? Math.round(v * 100) + "%"
          : v.toFixed(2) + "×"),
  );
  const complete = values.every((v) => v != null && v >= 0);
  return {
    confirmation: complete
      ? values.filter((v, i) => v! >= limits[i]).length * 25
      : null,
    risk: high
      ? "High"
      : reasons.length
        ? "Medium"
        : complete
          ? "Low"
          : "Unknown",
    reasons,
    signalAt: last.at,
    inputs,
  };
}
