import { isBelowDeadMc } from "../logic/lifecycle";
import { DEAD_LIQ_USD, WIN_RATE_LOSS_X } from "../intel/stats";
import type { N } from "../desk/model";

type Quote = { mc: N; priceAt: N; depthNow: N; feed: string };
export function latestQuote(values: Quote[], now: number) {
  return (
    values
      .filter(
        (v) =>
          v.priceAt != null &&
          v.priceAt <= now &&
          v.mc != null &&
          Number.isFinite(v.mc) &&
          v.mc >= 0,
      )
      .sort((a, b) => b.priceAt! - a.priceAt!)[0] ?? {
      mc: null,
      priceAt: null,
      depthNow: null,
      feed: "Unpriced",
    }
  );
}
export function activity(
  row: Quote & { dead: boolean; lock: number },
  now: number,
) {
  if (
    row.mc == null ||
    row.priceAt == null ||
    row.priceAt > now ||
    now - row.priceAt > 1800000
  )
    return "Needs price";
  if (isBelowDeadMc(row.mc)) return "MC below $5K";
  if (row.dead) return "Lifecycle dead";
  if (row.depthNow != null && row.depthNow < DEAD_LIQ_USD)
    return "Depth below $500";
  if (row.mc <= row.lock * WIN_RATE_LOSS_X) return "Down ≥85%";
  return "Active";
}
export function support(r: {
  dn: string;
  dnPoints?: N;
  intelCount: N;
  fomoCount: N;
  fomoScore: N;
  smart: N;
  flow: N;
  momentum: N;
  storyCount: N;
}) {
  const fomo =
    r.fomoCount != null
      ? "FOMO · " + r.fomoCount + " posts"
      : r.fomoScore != null
        ? "Manual FOMO · " + r.fomoScore
        : r.storyCount != null
          ? "Keel story · " + r.storyCount + " theses"
          : r.momentum != null
            ? "Intel momentum proxy · " + r.momentum
            : "FOMO pending";
  const deep =
    r.dn !== "Unchecked" || r.intelCount != null
      ? "Deepnets · " +
        [
          r.dn !== "Unchecked" ? r.dn : null,
          r.dnPoints != null ? r.dnPoints + "/100" : null,
          r.intelCount != null ? r.intelCount + " Intel" : null,
        ]
          .filter(Boolean)
          .join(" / ")
      : r.smart != null
        ? "Intel smart count proxy · " + r.smart
        : r.flow != null
          ? "Intel flow proxy · " + r.flow
          : "Deepnets pending";
  return [fomo, deep];
}
