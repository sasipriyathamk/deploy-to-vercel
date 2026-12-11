export type Quote = {
  observedAt: number;
  availableAt: number;
  marketCap: number;
  pool: string;
};

const minute = 60_000;

export function replayOutcome(
  quotes: readonly Quote[],
  entry: { at: number; marketCap: number; pool: string },
  asOf: number,
  horizon = 6 * 60 * minute,
) {
  if (!Number.isFinite(entry.marketCap) || entry.marketCap <= 0) {
    return { status: "unpriced" } as const;
  }
  const deadline = entry.at + horizon;
  const eligible = quotes.filter((quote) =>
    quote.pool === entry.pool && quote.observedAt > entry.at && quote.observedAt <= deadline
    && quote.availableAt >= quote.observedAt && quote.availableAt <= asOf
    && Number.isFinite(quote.marketCap) && quote.marketCap > 0,
  ).sort((a, b) => a.observedAt - b.observedAt);

  let previous: Quote | undefined;
  let targetAt: number | null = null;
  let stopAt: number | null = null;
  let peak = entry.marketCap;
  let gap = 0;
  let validPairs = 0;
  let samples = 0;
  for (const quote of eligible) {
    if (previous?.observedAt === quote.observedAt) {
      if (previous.marketCap !== quote.marketCap) return { status: "ambiguous" } as const;
      continue;
    }
    const elapsed = quote.observedAt - (previous?.observedAt ?? entry.at);
    gap = Math.max(gap, elapsed);
    if (quote.marketCap <= entry.marketCap / 10) stopAt ??= quote.observedAt;
    if (previous && elapsed >= minute && elapsed <= 15 * minute
        && previous.marketCap !== quote.marketCap) {
      const lower = Math.min(previous.marketCap, quote.marketCap);
      if (Math.max(previous.marketCap, quote.marketCap) <= 2 * lower) {
        validPairs++;
        peak = Math.max(peak, lower);
        if (lower >= 2 * entry.marketCap) targetAt ??= quote.observedAt;
      }
    }
    samples++;
    previous = quote;
  }
  gap = Math.max(gap, Math.min(asOf, deadline) - (previous?.observedAt ?? entry.at));
  const thin = samples < 12 || validPairs === 0 || gap > 30 * minute;
  const status = stopAt != null && (targetAt == null || stopAt < targetAt) ? "stop"
    : targetAt != null ? "win"
    : asOf < deadline ? "pending" : thin ? "insufficient" : "expired";
  return { status, stopAt, targetAt, peak, samples, gap, thin } as const;
}
