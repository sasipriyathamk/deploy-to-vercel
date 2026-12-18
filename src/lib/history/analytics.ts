/**
 * Research-only historical comparisons. A lock is a recorded observation, never
 * a simulated or executed fill. All times are UTC ISO strings at the boundary.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = 7 * 24 * HOUR;
export const HORIZONS = [
  { hours: 1, toleranceMinutes: 10 },
  { hours: 6, toleranceMinutes: 30 },
  { hours: 24, toleranceMinutes: 60 },
] as const;

export type Basis = "price" | "market cap";
export type ReviewTiming = "At/before lock" | "After lock" | null;
export type Observation = {
  at: number;
  price: number | null;
  mc: number | null;
};
export type LockInput = {
  mint: string;
  symbol: string | null;
  origin: string;
  lockedAt: string;
  nextLockAt: string | null;
  confidence: number | null;
  entryMc: number | null;
  entryPrice: number | null;
  entryLiquidity: number | null;
  peakMc: number | null;
  peakAt: string | null;
  hit2xAt: string | null;
  milestoneKnown: boolean;
  reviewStatus: string | null;
  reviewAt: string | null;
  samples: Observation[];
};

export type Checkpoint = {
  hours: number;
  /** Elapsed and not censored by a subsequent lock. */
  eligible: boolean;
  at: string | null;
  pct: number | null;
  basis: Basis | null;
  milestoneKnown: boolean;
  milestoneHit: boolean;
};
export type HistoryRow = {
  mint: string;
  symbol: string;
  origin: string;
  lockedAt: string;
  confidence: number | null;
  entryMc: number | null;
  entryPrice: number | null;
  entryLiquidity: number | null;
  peakMc: number | null;
  peakPct: number | null;
  hit2xAt: string | null;
  recordedDouble: boolean;
  milestoneKnown: boolean;
  eligible: boolean;
  reviewStatus: string | null;
  reviewTiming: ReviewTiming;
  checkpoints: Checkpoint[];
};
export type WaveExample = {
  mint: string;
  symbol: string;
  basis: Basis;
  peakAt: string;
  pullbackAt: string;
  recoveryAt: string;
  peakPct: number;
  drawdownPct: number;
  recoveryPct: number;
};
export type HistoryReport = {
  generatedAt: string;
  eventCount: number;
  archiveEventCount: number;
  currentEventCount: number;
  uniqueMints: number;
  eligibleCount: number;
  recordedDoubles: number;
  milestoneKnownCount: number;
  milestoneUnknownCount: number;
  reviewedCount: number;
  confidenceGroups: { label: string; count: number; known: number; doubles: number }[];
  horizons: {
    hours: number;
    toleranceMinutes: number;
    eligible: number;
    covered: number;
    positive: number;
    doubled: number;
    medianPct: number | null;
    milestoneKnown: number;
    milestoneHits: number;
    priceCount: number;
    marketCapCount: number;
  }[];
  deepnets: {
    status: string;
    reviews: number;
    eligible: number;
    milestoneKnown: number;
    doubles: number;
    prelock: number;
    prelockKnown: number;
    prelockDoubles: number;
    retrospective: number;
    retrospectiveKnown: number;
    retrospectiveDoubles: number;
  }[];
  secondWave: { eligible: number; observed: number; examples: WaveExample[] };
  rows: HistoryRow[];
};

function validNumber(n: number | null): n is number {
  return n !== null && Number.isFinite(n);
}
function positive(n: number | null): n is number {
  return validNumber(n) && n > 0;
}
function time(s: string | null): number | null {
  if (s === null) return null;
  const v = Date.parse(s);
  return Number.isFinite(v) ? v : null;
}
function iso(n: number): string {
  return new Date(n).toISOString();
}
function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const pivot = Math.floor(values.length / 2);
  return values.length % 2 ? values[pivot] : (values[pivot - 1] + values[pivot]) / 2;
}

function compare(sample: Observation, input: LockInput): { pct: number; basis: Basis } | null {
  if (positive(input.entryPrice) && positive(sample.price)) {
    const pct = (sample.price / input.entryPrice - 1) * 100;
    return Number.isFinite(pct) ? { pct, basis: "price" } : null;
  }
  if (positive(input.entryMc) && positive(sample.mc)) {
    const pct = (sample.mc / input.entryMc - 1) * 100;
    return Number.isFinite(pct) ? { pct, basis: "market cap" } : null;
  }
  return null;
}

/**
 * A second wave requires a sampled 2x, subsequent drop >=40% from the sampled
 * peak, then a later reclaim of that peak. This is a descriptive path pattern,
 * not an entry signal. Use one consistent value basis throughout the path.
 */
function wave(input: LockInput, samples: Observation[]): { sampledDouble: boolean; example: WaveExample | null } {
  // If a price baseline exists use price readings only, never splice an MC ratio
  // into a price path. Otherwise market cap is the explicitly labelled basis.
  const basis: Basis = positive(input.entryPrice) ? "price" : "market cap";
  const baseline = basis === "price" ? input.entryPrice : input.entryMc;
  if (!positive(baseline)) return { sampledDouble: false, example: null };
  let sampledDouble = false;
  let peak: { at: number; ratio: number } | null = null;
  let low: { at: number; ratio: number } | null = null;
  for (const sample of samples) {
    const value = basis === "price" ? sample.price : sample.mc;
    if (!positive(value)) continue;
    const ratio = value / baseline;
    if (!Number.isFinite(ratio)) continue;
    if (!peak) {
      if (ratio < 2) continue;
      sampledDouble = true;
      peak = { at: sample.at, ratio };
      continue;
    }
    if (sample.at <= peak.at) continue;
    if (low) {
      if (sample.at <= low.at) continue;
      if (ratio >= peak.ratio) {
        return {
          sampledDouble,
          example: {
            mint: input.mint, symbol: input.symbol || "Unnamed", basis,
            peakAt: iso(peak.at), pullbackAt: iso(low.at), recoveryAt: iso(sample.at),
            peakPct: (peak.ratio - 1) * 100,
            drawdownPct: (low.ratio / peak.ratio - 1) * 100,
            recoveryPct: (ratio / low.ratio - 1) * 100,
          },
        };
      }
      if (ratio < low.ratio) low = { at: sample.at, ratio };
    } else if (ratio >= peak.ratio) {
      peak = { at: sample.at, ratio };
    } else if (ratio <= 0.6 * peak.ratio) {
      low = { at: sample.at, ratio };
    }
  }
  return { sampledDouble, example: null };
}

function evaluate(input: LockInput, now: number): {
  row: HistoryRow;
  sampledDouble: boolean;
  waveExample: WaveExample | null;
} {
  const lockAt = time(input.lockedAt);
  const next = time(input.nextLockAt);
  const hit = time(input.hit2xAt);
  const eligible = lockAt !== null && lockAt <= now && positive(input.entryMc) &&
    input.entryMc >= 11_000 && input.entryMc <= 600_000 &&
    validNumber(input.confidence) && input.confidence >= 80 && input.confidence <= 100;
  const ordered = input.samples
    .filter(s => lockAt !== null && s.at > lockAt && s.at <= now &&
      (next === null || s.at < next) && s.at <= lockAt + WEEK)
    .sort((a, b) => a.at - b.at);
  // A corrupt/pre-lock/after-relock date is evidence unavailable, not a failure.
  const validHit = hit !== null && lockAt !== null && hit >= lockAt &&
    hit <= now && (next === null || hit < next);
  const milestoneKnown = input.milestoneKnown && (input.hit2xAt === null || validHit);
  const recordedDouble = milestoneKnown && validHit;
  const peakTime = time(input.peakAt);
  const validPeak = peakTime !== null && lockAt !== null && peakTime >= lockAt &&
    peakTime <= now && (next === null || peakTime < next) && positive(input.peakMc);
  const reviewAt = time(input.reviewAt);
  const reviewStatus = ["clean", "risky", "dangerous"].includes(input.reviewStatus || "")
    ? input.reviewStatus : null;
  const reviewTiming: ReviewTiming = reviewStatus && reviewAt !== null && lockAt !== null
    ? reviewAt <= lockAt ? "At/before lock" : "After lock"
    : null;
  const checkpoints: Checkpoint[] = HORIZONS.map(h => {
    const due = lockAt === null ? Infinity : lockAt + h.hours * HOUR;
    const checkpointEligible = eligible && due <= now && (next === null || next > due);
    let at: string | null = null;
    let value: { pct: number; basis: Basis } | null = null;
    if (checkpointEligible) {
      for (let i = ordered.length - 1; i >= 0; i--) {
        const sample = ordered[i];
        if (sample.at > due) continue;
        if (due - sample.at > h.toleranceMinutes * MINUTE) break;
        const v = compare(sample, input);
        if (v !== null) {
          at = iso(sample.at);
          value = v;
          break;
        }
      }
    }
    return {
      hours: h.hours, eligible: checkpointEligible, at,
      pct: value?.pct ?? null, basis: value?.basis ?? null,
      milestoneKnown: checkpointEligible && milestoneKnown,
      milestoneHit: checkpointEligible && recordedDouble && hit! <= due,
    };
  });
  const secondWave = eligible ? wave(input, ordered) : { sampledDouble: false, example: null };
  return {
    row: {
      mint: input.mint, symbol: input.symbol || "Unnamed", origin: input.origin,
      lockedAt: input.lockedAt, confidence: input.confidence,
      entryMc: input.entryMc, entryPrice: input.entryPrice, entryLiquidity: input.entryLiquidity,
      peakMc: validPeak ? input.peakMc : null,
      peakPct: validPeak && positive(input.entryMc) ? (input.peakMc! / input.entryMc - 1) * 100 : null,
      hit2xAt: recordedDouble ? input.hit2xAt : null,
      recordedDouble, milestoneKnown, eligible, reviewStatus, reviewTiming, checkpoints,
    },
    sampledDouble: secondWave.sampledDouble,
    waveExample: secondWave.example,
  };
}

/** Inputs must be the first distinct lock per mint, with the next lock time attached. */
export function buildHistoryReport(
  inputs: LockInput[],
  counts: { eventCount: number; archiveEventCount: number; currentEventCount: number },
  reviewCounts: Readonly<Record<string, number>>,
  now = Date.now(),
): HistoryReport {
  const evaluated = inputs.map(i => evaluate(i, now));
  const rows = evaluated.map(x => x.row).sort((a, b) => b.lockedAt.localeCompare(a.lockedAt) || a.mint.localeCompare(b.mint));
  const cohort = rows.filter(r => r.eligible);
  const doubles = (g: HistoryRow[]) => g.filter(r => r.recordedDouble).length;
  const known = (g: HistoryRow[]) => g.filter(r => r.milestoneKnown).length;
  const confidenceGroups = [
    { label: "80–82", lo: 80, hi: 82 },
    { label: "83–84", lo: 83, hi: 84 },
    { label: "85–89", lo: 85, hi: 89 },
    { label: "90+", lo: 90, hi: 100 },
  ].map(({ label, lo, hi }) => {
    const group = cohort.filter(r => r.confidence! >= lo && r.confidence! <= hi);
    return { label, count: group.length, known: known(group), doubles: doubles(group) };
  });
  const horizons = HORIZONS.map((h, idx) => {
    const checkpoints = cohort.map(r => r.checkpoints[idx]).filter(c => c.eligible);
    const values = checkpoints.flatMap(c => c.pct === null ? [] : [c.pct]);
    return {
      ...h, eligible: checkpoints.length, covered: values.length,
      positive: values.filter(v => v > 0).length,
      doubled: values.filter(v => v >= 100).length,
      medianPct: median(values),
      milestoneKnown: checkpoints.filter(c => c.milestoneKnown).length,
      milestoneHits: checkpoints.filter(c => c.milestoneHit).length,
      priceCount: checkpoints.filter(c => c.basis === "price").length,
      marketCapCount: checkpoints.filter(c => c.basis === "market cap").length,
    };
  });
  const deepnets = ["clean", "risky", "dangerous", "unreviewed"].map(status => {
    const group = cohort.filter(r => (r.reviewStatus ?? "unreviewed") === status);
    const prelock = group.filter(r => r.reviewTiming === "At/before lock");
    const retrospective = group.filter(r => r.reviewTiming === "After lock");
    return {
      status,
      reviews: status === "unreviewed" ? 0 : (reviewCounts[status] ?? 0),
      eligible: group.length, milestoneKnown: known(group), doubles: doubles(group),
      prelock: prelock.length, prelockKnown: known(prelock), prelockDoubles: doubles(prelock),
      retrospective: retrospective.length, retrospectiveKnown: known(retrospective),
      retrospectiveDoubles: doubles(retrospective),
    };
  });
  const examples = evaluated.flatMap(e => e.waveExample ? [e.waveExample] : [])
    .sort((a, b) => b.recoveryAt.localeCompare(a.recoveryAt) || a.mint.localeCompare(b.mint));
  return {
    generatedAt: iso(now), ...counts, uniqueMints: rows.length,
    eligibleCount: cohort.length,
    recordedDoubles: doubles(cohort),
    milestoneKnownCount: known(cohort),
    milestoneUnknownCount: cohort.length - known(cohort),
    reviewedCount: (reviewCounts.clean ?? 0) + (reviewCounts.risky ?? 0) + (reviewCounts.dangerous ?? 0),
    confidenceGroups, horizons, deepnets,
    secondWave: {
      eligible: evaluated.filter(e => e.sampledDouble).length,
      observed: examples.length,
      examples: examples.slice(0, 24),
    },
    rows,
  };
}
