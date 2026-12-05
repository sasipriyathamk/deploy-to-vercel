import { describe, expect, it } from "vitest";
import { classifyTrade, evaluateExits, exitLevels, trailPrice, type ExitKind } from "@/lib/trade/plan";

const T0 = Date.parse("2026-12-05T06:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
const none = new Set<ExitKind>();
const st = (p: Partial<Parameters<typeof evaluateExits>[0]> & { nowMin: number }) =>
  evaluateExits({ entry: 30_000, cur: 30_000, peak: 30_000, lockedAt: at(0), now: at(p.nowMin), priceFresh: true, fired: none, ...p });
const kinds = (e: { kind: string }[]) => e.map((x) => x.kind);

describe("trade label", () => {
  it("Tradeable needs fresh + entry under $50k + momentum 60+", () => {
    expect(classifyTrade({ entryMcap: 30_000, momentum: 60, archetype: "fresh" }).tag).toBe("tradeable");
    expect(classifyTrade({ entryMcap: 49_999, momentum: 75, archetype: "fresh" }).tag).toBe("tradeable");
    expect(classifyTrade({ entryMcap: 50_000, momentum: 75, archetype: "fresh" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 30_000, momentum: 59, archetype: "fresh" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 30_000, momentum: null, archetype: "fresh" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 30_000, momentum: 80, archetype: "young" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 30_000, momentum: 80, archetype: "unknown" }).tag).toBe("none");
  });
  it("Skip is non-fresh with entry $50k+, or any revival", () => {
    expect(classifyTrade({ entryMcap: 50_000, momentum: 90, archetype: "young" }).tag).toBe("skip");
    expect(classifyTrade({ entryMcap: 120_000, momentum: 10, archetype: "revival" }).tag).toBe("skip");
    expect(classifyTrade({ entryMcap: 20_000, momentum: 90, archetype: "revival" }).tag).toBe("skip");
    expect(classifyTrade({ entryMcap: 20_000, momentum: 90, archetype: "young" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 200_000, momentum: 90, archetype: "fresh" }).tag).toBe("none");
    expect(classifyTrade({ entryMcap: 200_000, momentum: 90, archetype: "unknown" }).tag).toBe("none");
  });
  it("levels: 1.5x, -40%, trail 30% off a peak above the lock", () => {
    const lv = exitLevels(30_000);
    expect(lv.takeHalf).toBe(45_000);
    expect(lv.stop).toBeCloseTo(18_000);
    expect(trailPrice(30_000, 30_000)).toBeNull();
    expect(trailPrice(30_000, null)).toBeNull();
    expect(trailPrice(30_000, 60_000)).toBeCloseTo(42_000);
  });
});

describe("exit events", () => {
  it("fires nothing for a flat token under 3h", () => {
    expect(st({ nowMin: 20 })).toEqual([]);
  });
  it("1.5x fires from the stored peak even if the current sample is below it (spike between samples)", () => {
    expect(kinds(st({ nowMin: 20, cur: 38_000, peak: 47_000 }))).toEqual(["take_half"]);
  });
  it("a peak above 1.5x with the price back under the trail fires take half and the trail together (gap)", () => {
    expect(kinds(st({ nowMin: 30, cur: 33_000, peak: 60_000 }))).toEqual(["take_half", "trail"]);
  });
  it("1.5x and the stop in the same gap fire both (order unknown)", () => {
    const e = st({ nowMin: 30, cur: 17_000, peak: 46_000 });
    expect(kinds(e)).toEqual(["take_half", "stop", "trail"]);
  });
  it("stop at exactly -40% fires, just above does not", () => {
    expect(kinds(st({ nowMin: 15, cur: 18_000 }))).toEqual(["stop"]);
    expect(kinds(st({ nowMin: 15, cur: 18_100 }))).toEqual([]);
  });
  it("trail needs a peak above the lock: a flat peak with -30% is not a trail", () => {
    expect(kinds(st({ nowMin: 15, cur: 20_000, peak: 30_000 }))).toEqual([]);
    expect(kinds(st({ nowMin: 15, cur: 28_000, peak: 41_000 }))).toEqual(["trail"]);
  });
  it("stop and trail are skipped on a stale price, but 1.5x from the peak still fires", () => {
    expect(kinds(st({ nowMin: 15, cur: 10_000, peak: 50_000, priceFresh: false }))).toEqual(["take_half"]);
  });
  it("each kind fires once: already-stored kinds are not returned again", () => {
    const fired = new Set<ExitKind>(["take_half", "stop", "trail"]);
    expect(st({ nowMin: 40, cur: 10_000, peak: 50_000, fired })).toEqual([]);
  });
  it("after a stop or trail exit, a later 1.5x does not alert", () => {
    expect(kinds(st({ nowMin: 60, cur: 50_000, peak: 50_000, fired: new Set<ExitKind>(["stop"]) }))).toEqual([]);
  });
  it("3h marker fires at 3h, once, with the state in the note; nothing before 3h", () => {
    expect(kinds(st({ nowMin: 179, cur: 36_000, peak: 40_000 }))).toEqual([]);
    const e = st({ nowMin: 180, cur: 36_000, peak: 40_000 });
    expect(kinds(e)).toEqual(["time_3h"]);
    expect(e[0]!.note).toContain("1.20x");
    expect(kinds(st({ nowMin: 200, fired: new Set<ExitKind>(["time_3h"]) }))).toEqual([]);
  });
  it("stops watching after 6h and ignores a clock before the lock", () => {
    expect(st({ nowMin: 361, cur: 10_000 })).toEqual([]);
    expect(st({ nowMin: -5, cur: 10_000 })).toEqual([]);
  });
  it("a missing current price only allows the peak and time events", () => {
    expect(kinds(st({ nowMin: 200, cur: null, peak: 50_000 }))).toEqual(["take_half", "time_3h"]);
  });
});
