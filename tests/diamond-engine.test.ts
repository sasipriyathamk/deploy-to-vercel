import { expect, test } from "vitest";
import { forwardOutcomes } from "../src/lib/diamond/engine";

const min = 60_000;
const point = (minutes: number, mc: number) => ({ at: minutes * min, mc });

test("outcomes follow the alert and preserve a sampled double through collapse", () => {
  const samples = [
    point(3, 100_000),
    point(15, 39_000),
    point(20, 60_000),
    point(70, 3_000),
    point(71, 900_000),
    point(0, 1_000_000),
  ];
  const result = forwardOutcomes(
    point(3, 30_000),
    samples.reverse(),
    70 * min,
  )!;
  expect(result.hitAt).toEqual({ 1.3: 15 * min, 1.6: 20 * min, 2: 20 * min });
  expect(result.peakX).toBe(2);
  expect(result.firstBelow5k).toBe(70 * min);
  expect(result.maxDrawdownPct).toBeCloseTo(-95);
  expect(result.gaps).toBe(1);
  expect(result.checkpoints[1].multiple).toBeCloseTo(0.1);
  expect(result.checkpoints[2].due).toBe(false);
});

test("a missing or late quote never implies loss or a flat fill", () => {
  const result = forwardOutcomes(
    point(0, 20_000),
    [point(10, NaN), point(80, 500)],
    75 * min,
  )!;
  expect(result.lastX).toBeNull();
  expect(result.maxDrawdownPct).toBeNull();
  expect(result.checkpoints[1].multiple).toBeNull();
  expect(forwardOutcomes(point(0, 0), [], 75 * min)).toBeNull();
});

import { analyze, verifiedSamples } from "../src/lib/diamond/engine";
import type { Sample } from "../src/lib/diamond/types";
const sample = (
  m: number,
  mc: number,
  extra: Partial<Sample> = {},
): Sample => ({
  at: new Date(m * min).toISOString(),
  mc,
  source: "test",
  ...extra,
});
const lock = sample(0, 20000, { lock: true, liq: 8000 });
const replay = (samples: Sample[], minutes: number) =>
  analyze(
    { mint: "mint", symbol: "TEST", samples: [lock, ...samples] },
    minutes * min,
  );

test("lock and migrated pool baselines are tracked independently", () => {
  const review = replay(
    [
      sample(2, 23000, { migrated: true }),
      sample(5, 1600, { liq: 1200 }),
      sample(10, 21000),
      sample(12, 22000),
      sample(15, 26000),
      sample(20, 27000),
      sample(25, 29000),
      sample(30, 30000, { lock: true }),
    ],
    30,
  );
  expect(review.locks).toHaveLength(2);
  expect(review.first.mc).toBe(20000);
  expect(review.signals.map((s) => s.kind)).toEqual([
    "Migration",
    "Distribution",
    "Survival",
    "Momentum",
    "Survival",
  ]);
  expect(review.signals[2].reason).toContain("sub-$5K");
  expect(review.signals[3].mc).toBe(27000);
  expect(review.signals[3].peak).toBeCloseTo(30000 / 27000);
});

test("second wave requires a real correction and confirmed reclaim", () => {
  const path = [
    sample(2, 40000),
    sample(5, 50000),
    sample(8, 35000),
    sample(10, 45000),
    sample(12, 46000),
    sample(14, 47000),
  ];
  const early = replay(path, 10);
  expect(early.signals.some((s) => s.kind === "Second wave")).toBe(false);
  const late = replay(path.reverse(), 12);
  const wave = late.signals.filter((s) => s.kind === "Second wave");
  expect(wave).toHaveLength(1);
  expect(wave[0].peak).toBeNull();
  expect(wave[0].latest).toBeNull();
  expect(late.peakMc).toBe(50000);
});

test("no confidence substitutes, no revival without activity, no stale buyer bonus", () => {
  const activity = {
    volume5m: 1800,
    trades5m: 25,
    buyShare: 60,
    pace: 7.7,
    liq: 9000,
    confidence: 90,
  };
  const quiet = sample(1, 16000, { pace: 0.8 });
  const observed = sample(8, 24000, activity);
  const a = replay([quiet, observed], 8);
  expect(a.signals.map((s) => s.kind)).toEqual(["Revival"]);
  expect(a.score).toBe(45);
  expect(a.coverage).toBe(50);
  expect(replay([quiet, observed], 15).score).toBe(25);
  expect(replay([quiet, observed], 24).stale).toBe(true);
  expect(replay([quiet, { ...observed, trades5m: 2 }], 8).signals).toHaveLength(
    0,
  );
});

test("same-time duplicates cannot confirm a crossing; later disputed quotes are quarantined", () => {
  const p = sample(3, 30000);
  const r = replay(
    [
      p,
      p,
      sample(10, 100000),
      sample(10, 20000),
      sample(12, 800000, { conflict: true }),
    ],
    12,
  );
  expect(r.signals).toHaveLength(0);
  expect(r.peakMc).toBe(30000);
  expect(r.stale).toBe(true);
  expect(r.risks).toContain("Quote conflict");
});
test("wallet and social counts are deduplicated and do not borrow a later peak", () => {
  const metrics = { wallets: 3, posts: 5 };
  const path = [
    sample(1, 18000, metrics),
    sample(6, 17000, metrics),
    sample(9, 100000),
  ];
  const r = replay(path, 6);
  expect(r.signals.map((s) => s.kind)).toEqual(["Wallets", "Social"]);
  expect(r.signals[0].latest).toBeCloseTo(17000 / 18000);
  expect(r.peakMc).toBe(lock.mc);
});

test("journal and engine reject conflicting implied supplies and preserve valid locks", () => {
  const first = { ...lock, price: 0.00002 };
  const bad = sample(2, 1000000, { price: 0.00002 });
  const good = sample(3, 30000, { price: 0.00003 });
  const path = [
    { ...first, conflict: true },
    first,
    bad,
    good,
    sample(5, 999999),
  ];
  expect(verifiedSamples(path, 4 * min)).toEqual([first, good]);
  expect(
    analyze({ mint: "a", symbol: "a", samples: path }, 4 * min).peakMc,
  ).toBe(30000);
});

test("frequent observations and missing windows cannot cause duplicate confirmations", () => {
  const path = [1, 1.5, 2, 2.5, 3, 3.5, 4].map((t) => sample(t, 26500));
  const confirmed = replay(path, 4);
  expect(confirmed.signals).toHaveLength(1);
  expect(confirmed.signals[0].at).toBe(sample(2, 26500).at);
  expect(
    replay([sample(1, 26500), sample(20, 26500)], 20).signals,
  ).toHaveLength(0);
});
