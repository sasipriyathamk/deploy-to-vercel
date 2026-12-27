// Point-in-time gross price changes, not executable fills or intraperiod peaks.
const horizons = [15, 60, 360, 1440, 2880, 4320, 10080];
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
export function rejectedOutcomes({ episodes, asOf = Date.now(), includeAllReasons = false }) {
  if (!stamp(asOf)) throw new RangeError("Invalid outcome cutoff (UTC milliseconds)");
  const seen = new Set();
  const rows = [];
  for (const e of episodes) {
    if (e.source !== "tracked") continue;
    const key = JSON.stringify([e.mint, String(e.lockId)]);
    if (seen.has(key)) throw new Error("Duplicate tracked lock " + key);
    seen.add(key);
    const events = (e.recorded ?? [])
      .filter((x) => stamp(x.at) && x.at <= asOf && (x.loggedAt ?? x.at) <= asOf && BigInt(x.at) * 1000n >= BigInt(e.lockId))
      .toSorted((a, b) => a.at - b.at);
    const last = events.at(-1);
    if (!last || events.some((x) => x.kind === "Open")) continue;
    const terminal =
      ["Expired", "Skip", "Veto", "Rejected"].includes(last.kind) ||
      (last.kind === "Wait" && last.retry === false);
    if (!terminal || (!includeAllReasons && !reasons.includes(last.reason))) continue;
    const pool = last.pair || e.pool;
    const marks = (e.marks ?? []).filter(
      (x) =>
        pool &&
        x.pool === pool &&
        x.mint === e.mint &&
        price(x.price) &&
        stamp(x.observed) &&
        stamp(x.received) && x.received <= asOf &&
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
    const outcomes = {};
    // Single pass over existing marks. No polling or synthetic historical fills.
    const selected = new Map();
    for (const mark of marks) {
      for (const minutes of horizons) {
        const target = last.at + minutes * 60000;
        if (mark.observed < target) break;
        // Longer windows accommodate the sparse historical sampling cadence.
        const deadline = target + (minutes > 360 ? 15 : 2) * 60000;
        if (mark.received > deadline) continue;
        const first = selected.get(minutes);
        if (!first || mark.received < first.received ||
            (mark.received === first.received && mark.observed < first.observed))
          selected.set(minutes, mark);
      }
    }
    for (const minutes of horizons) {
      const target = last.at + minutes * 60000;
      const deadline = target + (minutes > 360 ? 15 : 2) * 60000;
      const quote = selected.get(minutes);
      const status = !anchor ? "missing_anchor" : quote ? "observed"
        : asOf < deadline ? "pending" : "missing_quote";
      returns[minutes] = quote && anchor ? quote.price / anchor - 1 : null;
      outcomes[minutes] = {
        target, deadline, status,
        observed: quote?.observed ?? null, received: quote?.received ?? null,
        price: quote?.price ?? null,
      };
    }
    rows.push({
      mint: e.mint,
      lockId: e.lockId,
      reason: last.reason,
      at: last.at,
      pool,
      outcomes,
      anchor,
      returns,
    });
  }
  const summary = reasons.flatMap((reason) =>
    horizons.map((minutes) => {
      const group = rows.filter((x) => x.reason === reason);
      const pending = group.filter((x) => x.outcomes[minutes].status === "pending").length;
      const known = group.filter((x) => Number.isFinite(x.returns[minutes]));
      const n = known.length,
        distinctMints = new Set(known.map((x) => x.mint)).size;
      const rate = (fn) => (n ? known.filter((x) => fn(x.returns[minutes])).length / n : null);
      return {
        reason,
        minutes,
        n,
        distinctMints,
        pending,
        missing: group.length - n - pending,
        insufficientSample: distinctMints < 20,
        plus50: rate((x) => x >= 0.5),
        double: rate((x) => x >= 1),
        minus50: rate((x) => x <= -0.5),
      };
    }),
  );
  return { asOf, basis: "price_since_terminal_rejection", rows, summary };
}
