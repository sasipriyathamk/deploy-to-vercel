import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, alertStatusOf, drawdownFrom, filterRows, inRange, lockOverviewOf, parseAmount, sortRows, type Filters, type TokenRow } from "@/lib/tokens/view";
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
