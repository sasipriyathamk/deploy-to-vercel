// Point-in-time gross price changes, not executable fills or intraperiod peaks.
const horizons = [15, 60, 360];
const reasons = [
  "Model unavailable",
  "Score 80 below entry",
  "Thin liquidity",
  "Weak buy flow",
  "Unstable momentum",
  "Below entry band",
  "Outside 10m–24h window",
];
const price = (x) => Number.isFinite(x) && x > 0;
const stamp = (x) => Number.isSafeInteger(x) && x > 0;
export function rejectedOutcomes({ episodes }) {
  const rows = [];
  for (const e of episodes) {
    if (e.source !== "tracked") continue;
    const events = (e.recorded ?? [])
      .filter((x) => stamp(x.at) && BigInt(x.at) * 1000n >= BigInt(e.lockId))
      .toSorted((a, b) => a.at - b.at);
    const last = events.at(-1);
    if (!last || events.some((x) => x.kind === "Open")) continue;
    const terminal =
      ["Expired", "Skip", "Veto", "Rejected"].includes(last.kind) ||
      (last.kind === "Wait" && last.retry === false);
    if (!terminal || !reasons.includes(last.reason)) continue;
    const pool = last.pair || e.pool;
    const marks = (e.marks ?? []).filter(
      (x) =>
        pool &&
        x.pool === pool &&
        x.mint === e.mint &&
        price(x.price) &&
        stamp(x.observed) &&
        stamp(x.received) &&
        x.observed <= x.received &&
        x.received - x.observed <= 120000,
    );
    const anchor =
      last.pair === pool && price(last.price) && pool
        ? last.price
        : (marks
            .filter((x) => x.received <= last.at && last.at - x.observed <= 120000)
            .toSorted((a, b) => b.observed - a.observed)[0]?.price ?? null);
    const returns = {};
    for (const minutes of horizons) {
      const target = last.at + minutes * 60000;
      const quote = marks
        .filter((x) => x.observed >= target && x.received <= target + 120000)
        .toSorted((a, b) => a.received - b.received)[0];
      returns[minutes] = quote && anchor ? quote.price / anchor - 1 : null;
    }
    rows.push({
      mint: e.mint,
      lockId: e.lockId,
      reason: last.reason,
      at: last.at,
      anchor,
      returns,
    });
  }
  const summary = reasons.flatMap((reason) =>
    horizons.map((minutes) => {
      const group = rows.filter((x) => x.reason === reason);
      const known = group.filter((x) => Number.isFinite(x.returns[minutes]));
      const n = known.length,
        distinctMints = new Set(known.map((x) => x.mint)).size;
      const rate = (fn) => (n ? known.filter((x) => fn(x.returns[minutes])).length / n : null);
      return {
        reason,
        minutes,
        n,
        distinctMints,
        missing: group.length - n,
        insufficientSample: distinctMints < 20,
        plus50: rate((x) => x >= 0.5),
        double: rate((x) => x >= 1),
        minus50: rate((x) => x <= -0.5),
      };
    }),
  );
  return { rows, summary };
}
