import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, alertStatusOf, drawdownFrom, entryLockMc, filterRows, inLockMcBand, inRange, lockMcBandCounts, lockOverviewOf, parseAmount, sortRows, type Filters, type TokenRow } from "@/lib/tokens/view";
import { exceedsMaxMcap, mcapBand, MAX_MCAP_USD } from "@/lib/market-bands";
import { evaluateGates } from "@/lib/tokens/lookup";

const row = (p: Partial<TokenRow>): TokenRow => ({
  mint: "m", symbol: null, name: null, imageUrl: null, status: "watching", createdAt: null, priceUsd: null, mcapUsd: null,
  entryMcapUsd: null, liqUsd: null, volH1: null, holders: null, confidence: null, confDelta: null, safety: null, momentum: null,
  flow: null, gainPct: null, peakGainPct: null, drawdownPct: null, late: false, conviction: false, launchpad: null, gmgn: null, lock: null, ...p,
});

describe("token table filters", () => {
  it("ranges: open, inclusive, swapped, null values", () => {
    expect(inRange(null, { min: null, max: null })).toBe(true);
    expect(inRange(null, { min: 80, max: null })).toBe(false);
    expect(inRange(80, { min: 80, max: 80 })).toBe(true);
    expect(inRange(50, { min: 100, max: 10 })).toBe(true);
    expect(inRange(5, { min: 100, max: 10 })).toBe(false);
    expect(inRange(5, { min: Number.NaN, max: null })).toBe(true);
  });
  it("parses amounts", () => {
    expect(parseAmount("50k")).toBe(50_000);
    expect(parseAmount("$1.2M")).toBe(1_200_000);
    expect(parseAmount(" ")).toBeNull();
    expect(parseAmount("abc")).toBeNaN();
  });
  it("drawdown is positive and 0 at peak", () => {
    expect(drawdownFrom(50, 100)).toBe(50);
    expect(drawdownFrom(120, 100)).toBe(0);
    expect(drawdownFrom(null, 100)).toBeNull();
  });
  it("default Conf80 locked keeps faded locks and is not the same as conf ≥ 80 now", () => {
    const lock = { lockedAt: "2026-11-26T00:00:00Z", entryConfidence: 83, minConfidence: 70, entryPriceUsd: 1, entryMcapUsd: 1000, gainPct: -10, peakGainPct: 20, entrySafety: null, entryMomentum: null, entryFlow: null };
    const rows = [
      row({ mint: "locked-now", confidence: 85, lock }),
      row({ mint: "locked-faded", confidence: 75, lock }),
      row({ mint: "hot-unlocked", confidence: 82 }),
    ];
    expect(filterRows(rows, DEFAULT_FILTERS).map((r) => r.mint)).toEqual(["locked-now", "locked-faded"]);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, only: [], confidence: { min: 80, max: null } }).map((r) => r.mint)).toEqual(["locked-now", "hot-unlocked"]);
  });
  it("open filters apply conf, status, labels and mcap", () => {
    const open: Filters = { ...DEFAULT_FILTERS, only: [] };
    const rows = [
      row({ mint: "a", confidence: 85, mcapUsd: 300_000, late: true, status: "watching" }),
      row({ mint: "b", confidence: 80, gmgn: { smartDegen: 2 }, status: "watching" }),
      row({ mint: "c", confidence: 79, status: "archived" }),
      row({ mint: "d", confidence: null, status: "seen" }),
    ];
    expect(filterRows(rows, open).map((r) => r.mint)).toEqual(["a", "b", "c", "d"]);
    expect(filterRows(rows, { ...open, confidence: { min: 80, max: null } }).map((r) => r.mint)).toEqual(["a", "b"]);
    expect(filterRows(rows, { ...open, status: "watching" }).map((r) => r.mint)).toEqual(["a", "b"]);
    expect(filterRows(rows, { ...open, status: "archived" }).map((r) => r.mint)).toEqual(["c"]);
    expect(filterRows(rows, { ...open, status: "other" }).map((r) => r.mint)).toEqual(["d"]);
    expect(filterRows(rows, { ...open, hide: ["late"] }).map((r) => r.mint)).toEqual(["b", "c", "d"]);
    expect(filterRows(rows, { ...open, only: ["sm"] }).map((r) => r.mint)).toEqual(["b"]);
    expect(filterRows(rows, { ...open, mc: { min: 100_000, max: null } }).map((r) => r.mint)).toEqual(["a"]);
    expect(sortRows(rows, "mcap", "asc").map((r) => r.mint)).toEqual(["a", "b", "c", "d"]);
    expect(sortRows(rows, "confidence", "desc").map((r) => r.mint)).toEqual(["a", "b", "c", "d"]);
  });
  it("filters the Conviction band and ignores tokens over $50M", () => {
    const rows = [
      row({ mint: "early", confidence: 85, mcapUsd: 80_000 }),
      row({ mint: "late", confidence: 85, mcapUsd: 300_000, late: true }),
      row({ mint: "conv", confidence: 85, mcapUsd: 800_000, conviction: true }),
      row({ mint: "pump", confidence: 85, mcapUsd: 900_000_000 }),
    ];
    const open: Filters = { ...DEFAULT_FILTERS, only: [] };
    expect(filterRows(rows, { ...open, band: "conviction" }).map((r) => r.mint)).toEqual(["conv"]);
    expect(filterRows(rows, { ...open, band: "late" }).map((r) => r.mint)).toEqual(["late"]);
    expect(mcapBand(199_999)).toBe("early");
    expect(mcapBand(200_000)).toBe("late");
    expect(mcapBand(500_000)).toBe("conviction");
    expect(mcapBand(MAX_MCAP_USD)).toBe("conviction");
    expect(mcapBand(MAX_MCAP_USD + 1)).toBeNull();
    expect(exceedsMaxMcap(null, 51_000_000)).toBe(true);
    expect(exceedsMaxMcap(40_000_000, 60_000_000)).toBe(false);
  });
});

describe("lookup gates", () => {
  it("mirrors pipeline gates", () => {
    const g = evaluateGates({ mint: "x", pairCount: 1, liqUsd: 5000, mcapUsd: 50_000, volH1: 10_000, volM5: 100, t5VolM5: null, buysM5: 3, priceUsd: 1, firstSeenPrice: null, confidence: 81, honeypot: false });
    const by = Object.fromEntries(g.map((x) => [x.key, x.pass]));
    expect(by).toMatchObject({ junk: true, pair: true, t15: true, liq3k: true, vol: true, buys: false, conf80: true, buys5: false, band: true });
    expect(evaluateGates({ mint: "x", pairCount: 0, liqUsd: null, mcapUsd: null, volH1: null, volM5: null, t5VolM5: null, buysM5: null, priceUsd: null, firstSeenPrice: null, confidence: 80, honeypot: null }).find((x) => x.key === "conf80")!.pass).toBe(false);
  });
});

describe("conf80 lock overview and alert status", () => {
  const lock = { lockedAt: "2026-11-26T00:00:00Z", entryConfidence: 81, minConfidence: 70, entryPriceUsd: 1, entryMcapUsd: 20_000, gainPct: 10, peakGainPct: 120, entrySafety: null, entryMomentum: null, entryFlow: null };
  it("does not count a pre-lock peak as a Conf80 win", () => {
    const overview = lockOverviewOf([
      row({ lock: { ...lock, peakGainPct: null }, peakGainPct: 300, mcapUsd: 25_000 }),
    ]);
    expect(overview).toMatchObject({ total: 1, resolved: 0, inProfit: 0, hit2x: 0 });
  });

  it("counts stages, profit, 2x and archetypes for locked tokens only", () => {
    const rows = [
      row({ mint: "a", lock, gainPct: 10, peakGainPct: 120, lifecycle: { archetype: "fresh", archetypeLabel: "Fresh", lifecycleStage: "active", stageLabel: "Active", timeToPeakMinutes: 60, waveCount: 1 } as TokenRow["lifecycle"] }),
      row({ mint: "b", lock: { ...lock, gainPct: -20, peakGainPct: 40 }, gainPct: -20, peakGainPct: 40, lifecycle: { archetype: "revival", archetypeLabel: "Revival 53d", lifecycleStage: "survived_dip", stageLabel: "Survived dip · W2", timeToPeakMinutes: 90, waveCount: 2 } as TokenRow["lifecycle"] }),
      row({ mint: "c", alertedAt: "2026-11-26T01:00:00Z" }),
    ];
    const ov = lockOverviewOf(rows as TokenRow[]);
    expect(ov.total).toBe(2);
    expect(ov.active).toBe(1);
    expect(ov.survivedDip).toBe(1);
    expect(ov.inProfit).toBe(1);
    expect(ov.hit2x).toBe(1);
    expect(ov.archetypes.find((a) => a.key === "fresh")).toMatchObject({ locks: 1, hit2x: 1 });
    expect(ov.archetypes.find((a) => a.key === "revival")).toMatchObject({ locks: 1, hit2x: 0 });
    expect(ov.medianTimeToPeakMinutes).toBe(75);
    expect(alertStatusOf(rows[0] as TokenRow)).toBe("locked");
    expect(alertStatusOf(rows[2] as TokenRow)).toBe("alerted");
    expect(alertStatusOf(row({}))).toBe("watching");
  });
});

describe("entry MC band filters and live Conf80 stats", () => {
  const lockOf = (entry: number, gain: number, peak: number) => ({
    lockedAt: "2026-11-26T00:00:00Z", entryConfidence: 81, minConfidence: 70, entryPriceUsd: 1,
    entryMcapUsd: entry, gainPct: gain, peakGainPct: peak, entrySafety: null, entryMomentum: null, entryFlow: null,
  });
  const life = (arch: "fresh" | "young" | "revival") => ({
    archetype: arch, archetypeLabel: arch, lifecycleStage: "active", stageLabel: "Active", timeToPeakMinutes: 30, waveCount: 1,
  } as TokenRow["lifecycle"]);

  it("uses lock entry MC, falls back to current MC, and treats overlapping under-bands correctly", () => {
    expect(entryLockMc(row({ lock: lockOf(40_000, 10, 20), entryMcapUsd: 99_000, mcapUsd: 200_000 }))).toBe(40_000);
    expect(entryLockMc(row({ entryMcapUsd: 70_000, mcapUsd: 200_000 }))).toBe(70_000);
    expect(entryLockMc(row({ mcapUsd: 90_000 }))).toBe(90_000);
    expect(inLockMcBand(40_000, "under50")).toBe(true);
    expect(inLockMcBand(40_000, "under80")).toBe(true);
    expect(inLockMcBand(40_000, "under200")).toBe(true);
    expect(inLockMcBand(40_000, "mid200")).toBe(false);
    expect(inLockMcBand(250_000, "mid200")).toBe(true);
    expect(inLockMcBand(600_000, "over500")).toBe(true);
    expect(inLockMcBand(null, "under50")).toBe(false);
    expect(inLockMcBand(null, "all")).toBe(true);
  });

  it("updates winrate and 2x by selected entry MC band and stays safe at 0", () => {
    const rows = [
      row({ mint: "a", lock: lockOf(30_000, 20, 40), lifecycle: life("fresh") }),
      row({ mint: "b", lock: lockOf(60_000, -10, 150), lifecycle: life("young") }),
      row({ mint: "c", lock: lockOf(250_000, 5, 10), lifecycle: life("revival") }),
      row({ mint: "d" }),
    ];
    const counts = lockMcBandCounts(rows);
    expect(counts.all).toBe(3);
    expect(counts.under50).toBe(1);
    expect(counts.under80).toBe(2);
    expect(counts.under200).toBe(2);
    expect(counts.mid200).toBe(1);
    expect(counts.over500).toBe(0);

    const under80 = lockOverviewOf(rows.filter((r) => r.lock && inLockMcBand(entryLockMc(r), "under80")));
    expect(under80.total).toBe(2);
    expect(under80.inProfit).toBe(1); // b hit 2x (sticky); a is still watched under 2x, left out of the rate
    expect(under80.inProfitPct).toBe(100);
    expect(under80.hit2x).toBe(1);
    expect(under80.hit2xPct).toBe(50);

    const empty = lockOverviewOf(rows.filter((r) => r.lock && inLockMcBand(entryLockMc(r), "over500")));
    expect(empty.total).toBe(0);
    expect(empty.inProfitPct).toBe(0);
    expect(Number.isFinite(empty.inProfitPct)).toBe(true);

    const open: Filters = { ...DEFAULT_FILTERS, only: [], lockMc: "under50" };
    expect(filterRows(rows, open).map((r) => r.mint)).toEqual(["a"]);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, lockMc: "mid200" }).map((r) => r.mint)).toEqual(["c"]);
  });
});


describe("honest trader winrate and life filters", () => {
  const lockOf = (entry: number, gain: number, peak: number) => ({
    lockedAt: "2026-11-26T00:00:00Z", entryConfidence: 81, minConfidence: 70, entryPriceUsd: 1,
    entryMcapUsd: entry, gainPct: gain, peakGainPct: peak, entrySafety: null, entryMomentum: null, entryFlow: null,
  });
  const life = (stage: string, arch: "fresh" | "young" | "revival" | "unknown" = "fresh", extras: Record<string, unknown> = {}) => ({
    archetype: arch, archetypeLabel: arch, lifecycleStage: stage, stageLabel: stage, timeToPeakMinutes: 30, waveCount: 1, ...extras,
  } as TokenRow["lifecycle"]);

  it("counts every locked token including dead/failed ones; a rug after 2x stays a win", () => {
    const rows = [
      row({ mint: "win", lock: lockOf(20_000, 40, 120), mcapUsd: 28_000, lifecycle: life("active", "fresh") }),
      row({ mint: "red", lock: lockOf(20_000, -30, 10), mcapUsd: 14_000, lifecycle: life("cooling", "young") }),
      row({ mint: "dead-red", lock: lockOf(25_000, -80, 5), mcapUsd: 3_000, lifecycle: life("dead", "revival") }),
      // Hit 2x then died: sticky win, even if a stale current gain is still on the row.
      row({ mint: "dead-green", lock: lockOf(18_000, 50, 120), mcapUsd: 2_500, lifecycle: life("dead", "fresh") }),
    ];
    const ov = lockOverviewOf(rows);
    expect(ov.total).toBe(4);
    expect(ov.dead).toBe(2);
    expect(ov.inProfit).toBe(2); // win + dead-green; red is still watched (pending); dead-red never hit 2x
    expect(ov.inProfitPct).toBeCloseTo(66.667, 2);
    expect(ov.hit2x).toBe(2); // peak 2x still counts on the same locked set
    expect(ov.archetypes.find((a) => a.key === "fresh")).toMatchObject({ locks: 2, hit2x: 2 });

    const under50 = lockOverviewOf(rows.filter((r) => r.lock && inLockMcBand(entryLockMc(r), "under50")));
    expect(under50.total).toBe(4);
    expect(under50.inProfit).toBe(2);
  });

  it("filters by archetype and lifecycle stage and composes with Conf80 locked + MC band + search", () => {
    const rows = [
      row({ mint: "a", symbol: "YOUNG", lock: lockOf(30_000, 10, 20), lifecycle: life("active", "young") }),
      row({ mint: "b", symbol: "FRESH", lock: lockOf(40_000, -10, 5), lifecycle: life("cooling", "fresh") }),
      row({ mint: "c", symbol: "REV", lock: lockOf(250_000, -90, 0), mcapUsd: 2_000, lifecycle: life("dead", "revival") }),
      row({ mint: "d", symbol: "WATCH", lifecycle: life("watching", "unknown") }),
    ];
    const locked: Filters = { ...DEFAULT_FILTERS, only: ["locked"] };
    expect(filterRows(rows, { ...locked, archetype: "young" }).map((r) => r.mint)).toEqual(["a"]);
    expect(filterRows(rows, { ...locked, stage: "dead" }).map((r) => r.mint)).toEqual(["c"]);
    expect(filterRows(rows, { ...locked, lockMc: "under50", archetype: "fresh" }).map((r) => r.mint)).toEqual(["b"]);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, only: [], query: "rev", stage: "dead" }).map((r) => r.mint)).toEqual(["c"]);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, only: [], stage: "watching" }).map((r) => r.mint)).toEqual(["d"]);
  });
});


describe("first-lock overview (re-locks excluded, A+ at lock)", () => {
  const lockOf = (entry: number, gain: number, peak: number, extra: Record<string, unknown> = {}) => ({
    lockedAt: "2026-11-26T00:00:00Z", entryConfidence: 81, minConfidence: 70, entryPriceUsd: 1,
    entryMcapUsd: entry, gainPct: gain, peakGainPct: peak, entrySafety: null, entryMomentum: null, entryFlow: null, ...extra,
  });
  it("excludes re-locks from winrate, 2x, median peak and band counts, but reports them separately", () => {
    const rows = [
      row({ mint: "first-win", lock: lockOf(20_000, 40, 80) }),
      row({ mint: "first-loss", lock: lockOf(20_000, -20, 10) }),
      row({ mint: "relock-green", lock: lockOf(20_000, 90, 200, { relock: true }) }),
    ];
    const ov = lockOverviewOf(rows);
    expect(ov.total).toBe(2);
    expect(ov.relocks).toBe(1);
    expect(ov.inProfit).toBe(0); // both first locks are still watched and never hit 2x
    expect(ov.inProfitPct).toBe(0);
    expect(ov.hit2x).toBe(0);
    expect(ov.medianPeakPct).toBe(45);
    expect(lockMcBandCounts(rows).all).toBe(2);
    expect(lockMcBandCounts(rows).under50).toBe(2);
  });

  it("A+ only (at lock) does not count a later A+, and default winrate is sticky 2x after entry", () => {
    const rows = [
      row({ mint: "at-lock-red", lock: lockOf(20_000, -10, 22.5, { aPlusAtLock: true }) }),
      row({ mint: "later-green", lock: lockOf(20_000, 30, 40, { aPlusAtLock: false }) }),
    ] as TokenRow[];
    const all = lockOverviewOf(rows);
    expect(all.total).toBe(2);
    expect(all.inProfit).toBe(0); // neither hit 2x; both still watched, so not losses yet
    expect(all.inProfitPct).toBe(0);
    const aplus = lockOverviewOf(rows.filter((r) => r.lock?.aPlusAtLock));
    expect(aplus.total).toBe(1);
    expect(aplus.inProfit).toBe(0);
    expect(aplus.inProfitPct).toBe(0);
    expect(aplus.medianPeakPct).toBe(22.5);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, aPlusOnly: true }).map((r) => r.mint)).toEqual(["at-lock-red"]);
  });
});

