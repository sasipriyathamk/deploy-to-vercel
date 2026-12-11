export type RankReading = {
  at: number;
  holders: number | null;
  smart: number | null;
  buy: number | null;
  swaps: number | null;
  bots: number | null;
  bundlers: number | null;
  top10: number | null;
};

const minute = 60_000;
const count = (value: number | null): value is number =>
  value != null && Number.isSafeInteger(value) && value >= 0;
const fraction = (value: number | null): value is number =>
  value != null && Number.isFinite(value) && value >= 0 && value <= 1;
const points = (value: number, bounds: readonly number[]) =>
  bounds.filter((bound) => value >= bound).length * 2;

export function buyerQuality(readings: readonly RankReading[], asOf: number, maxAgeMinutes = 20) {
  const available = readings.filter((reading) => reading.at <= asOf);
  const current = available.reduce<RankReading | null>(
    (latest, reading) => !latest || reading.at > latest.at ? reading : latest, null,
  );
  if (!current) return null;
  const target = current.at - 30 * minute;
  const prior = available.filter((reading) => Math.abs(reading.at - target) <= 5 * minute)
    .sort((a, b) => Math.abs(a.at - target) - Math.abs(b.at - target) || a.at - b.at)[0] ?? null;
  const holderGrowth = prior && count(prior.holders) && prior.holders >= 25 && count(current.holders)
    ? (current.holders - prior.holders) / prior.holders : null;
  const smartGrowth = prior && count(prior.smart) && count(current.smart)
    ? (current.smart - prior.smart) / Math.max(10, prior.smart) : null;
  const factors = [
    { label: "Holder growth", value: holderGrowth, points: holderGrowth == null ? null : points(holderGrowth, [-.2, -.1, 0, .1, .3]) },
    { label: "Smart-tagged growth", value: smartGrowth, points: smartGrowth == null ? null : prior?.smart === 0 && current.smart === 0 ? 0 : points(smartGrowth, [-.2, -.1, 0, .1, .25]) },
    { label: "Buy share · 1h", value: current.buy, points: fraction(current.buy) && count(current.swaps) && current.swaps >= 50 ? points(current.buy, [.4, .45, .5, .53, .58]) : null },
    { label: "Bot share", value: current.bots, points: fraction(current.bots) ? 10 - points(current.bots, [.1, .2, .3, .4, .5]) : null },
    { label: "Bundler share", value: current.bundlers, points: fraction(current.bundlers) ? 10 - points(current.bundlers, [.05, .1, .2, .25, .35]) : null },
    { label: "Top 10 concentration", value: current.top10, points: fraction(current.top10) ? 10 - points(current.top10, [.15, .2, .3, .4, .5]) : null },
  ];
  const coverage = factors.filter((factor) => factor.points != null).length;
  const participation = factors.slice(0, 3).reduce((sum, factor) => sum + (factor.points ?? 0), 0);
  const distribution = factors.slice(3).reduce((sum, factor) => sum + (factor.points ?? 0), 0);
  const warnings = [
    fraction(current.bots) && current.bots >= .4 && "High bot share",
    fraction(current.bundlers) && current.bundlers >= .25 && "High bundler share",
    fraction(current.top10) && current.top10 >= .4 && "Concentrated top holders",
  ].filter(Boolean) as string[];

  return {
    version: "bq-v1", at: current.at, current, prior, factors, coverage, warnings,
    stale: asOf - current.at > maxAgeMinutes * minute,
    participation: coverage === 6 ? participation : null,
    distribution: coverage === 6 ? distribution : null,
    score: coverage === 6 ? participation + distribution : null,
  };
}
