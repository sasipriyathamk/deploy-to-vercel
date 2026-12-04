import { describe, expect, it } from "vitest";
import { applyHistory, applyObservation, toPublic, type LifeObs, type LifeState } from "@/lib/logic/lifecycle";

const T0 = Date.parse("2026-12-04T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
const created = (hoursBeforeT0: number) => new Date(T0 - hoursBeforeT0 * 3_600_000);
const base = (p: Partial<LifeObs> = {}): Omit<LifeObs, "now"> => ({
  createdAt: created(2), firstSeenAt: at(0), lockedAt: at(10), lockEntryMcap: 20_000, lockEntryConf: 82,
  confidence: 82, mcapUsd: null, peakMcapUsd: null, peakAt: null, volH1: 50_000, volH24: 200_000, volM5: 5_000,
  buysM5: 20, sellsM5: 20, buysH1: 200, sellsH1: 180, sniperBuySol: null, sniperStillHolding: null, ...p,
});
/** One observation per [minute, mcap, conf]. */
function run(points: [number, number | null, number | null][], p: Partial<LifeObs> = {}): LifeState {
  return applyHistory(points.map(([m, mc, conf]) => ({ ...base(p), now: at(m), mcapUsd: mc, confidence: conf })));
}
const kinds = (s: LifeState) => s.milestones.map((m) => m.kind);

describe("market-cap lifecycle milestones", () => {
  it("a confidence-only drop is a conf_dip, not a price dip", () => {
    const s = run([[10, 20_000, 90], [20, 21_000, 78], [30, 21_500, 77]]);
    expect(kinds(s)).toContain("conf_dip");
    expect(kinds(s)).not.toContain("dip");
    expect(s.lifecycleStage).toBe("active");
  });

  it("a price dip needs the market cap to fall; fresh tokens dip at 20%, older ones at 25%", () => {
    const freshPts: [number, number, number][] = [[10, 20_000, 82], [20, 30_000, 83], [30, 23_700, 83]];
    expect(kinds(run(freshPts))).toContain("dip");
    expect(kinds(run(freshPts, { createdAt: created(24 * 40) }))).not.toContain("dip");
    const dip = run(freshPts).milestones.find((m) => m.kind === "dip")!;
    expect(dip.mcapUsd).toBe(23_700);
    expect(dip.offPeakPct).toBeCloseTo(21, 0);
    expect(dip.vsLockPct).toBeCloseTo(18.5, 1);
  });

  it("records 2x / 3x / 5x from the lock entry once each, and ignores a pre-lock peak", () => {
    const pre = run([[0, 60_000, 70], [5, 30_000, 75], [10, 20_000, 82], [20, 30_000, 83]]);
    expect(kinds(pre).filter((k) => k.startsWith("gain_"))).toEqual([]);
    const s = run([[10, 20_000, 82], [20, 41_000, 85], [30, 65_000, 86], [40, 101_000, 88], [50, 110_000, 88]]);
    expect(kinds(s).filter((k) => k.startsWith("gain_"))).toEqual(["gain_2x", "gain_3x", "gain_5x"]);
    const g2 = s.milestones.find((m) => m.kind === "gain_2x")!;
    expect(g2.at).toBe(at(20).toISOString());
    expect(g2.vsLockPct).toBeCloseTo(105, 0);
  });

  it("uses the lock's stored after-entry peak on the live tick (no replay leak)", () => {
    const hist = run([[10, 20_000, 82], [20, 25_000, 83]]);
    expect(kinds(hist)).not.toContain("gain_2x");
    const live = applyObservation(hist, { ...base(), now: at(60), mcapUsd: 30_000, lockPeakMcap: 45_000, lockPeakAt: at(35) });
    const g2 = live.milestones.find((m) => m.kind === "gain_2x")!;
    expect(g2.at).toBe(at(35).toISOString());
    expect(live.peakMc).toBe(45_000);
    expect(kinds(live)).toContain("giveback");
  });

  it("marks one giveback per peak after a 2x run", () => {
    const s = run([[10, 20_000, 82], [20, 50_000, 85], [30, 34_000, 80], [40, 30_000, 78], [50, 28_000, 78]]);
    expect(kinds(s).filter((k) => k === "giveback")).toHaveLength(1);
    expect(s.milestones.find((m) => m.kind === "giveback")!.note).toMatch(/after 2x · now 1\.70x lock/);
  });

  it("marks dead under $5k or 85%+ off peak even with live volume, and leaves cooling", () => {
    const hard = run([[10, 20_000, 82], [20, 40_000, 84], [30, 25_000, 70], [40, 5_800, 60]]);
    expect(kinds(hard)).toContain("dead");
    expect(hard.lifecycleStage).toBe("dead");
    const below = run([[10, 20_000, 82], [20, 12_000, 70], [30, 4_900, 60]]);
    expect(below.milestones.find((m) => m.kind === "dead")!.note).toBe("MC below $5k");
  });

  it("a dead token's bounce off the floor is not a recovery until it reclaims half its peak", () => {
    const s = run([[10, 20_000, 82], [20, 40_000, 84], [30, 5_500, 60], [40, 9_000, 62], [50, 22_000, 75]]);
    const k = kinds(s);
    const deadIdx = k.indexOf("dead");
    expect(deadIdx).toBeGreaterThan(-1);
    const recAfterDead = s.milestones.filter((m, i) => m.kind === "recovery" && i > deadIdx);
    expect(recAfterDead.map((m) => m.mcapUsd)).toEqual([22_000]);
  });

  it("after a recovery, dips are measured off the new local high (no dip spam far below the peak)", () => {
    const s = run([[10, 20_000, 82], [20, 100_000, 85], [30, 40_000, 70], [40, 62_000, 75], [50, 58_000, 74], [60, 56_000, 74]]);
    expect(kinds(s).filter((k) => k === "dip")).toHaveLength(1);
    expect(kinds(s)).toContain("recovery");
  });

  it("public milestones carry the move to the current market cap", () => {
    const s = run([[10, 20_000, 82], [20, 40_000, 84], [30, 30_000, 80]]);
    const pub = toPublic(s);
    expect(pub.currentMcap).toBe(30_000);
    expect(pub.nowVsLockPct).toBe(50);
    const lock = pub.milestones!.find((m) => m.kind === "conf80_lock")!;
    expect(lock.toNowPct).toBe(50);
    expect(pub.milestones!.find((m) => m.kind === "gain_2x")!.toNowPct).toBe(-25);
  });

  it("adds a missing conf80_lock milestone on the next sync when history ends before the lock", () => {
    const hist = run([[0, 15_000, 78], [5, 18_000, 80]]);
    expect(kinds(hist)).not.toContain("conf80_lock");
    const live = applyObservation(hist, { ...base(), now: at(12), mcapUsd: 20_500, confidence: 83 });
    expect(kinds(live)).toContain("conf80_lock");
  });
});

describe("stage follows the current market cap", () => {
  it("an open price dip after an earlier recovery is cooling, not survived_dip", () => {
    const s = run([[10, 20_000, 82], [20, 15_000, 80], [30, 30_000, 85], [40, 100_000, 88], [50, 45_000, 85]]);
    expect(s.dipRecoveries).toBeGreaterThan(0);
    expect(s.cursor.inDip).toBe(true);
    expect(s.lifecycleStage).toBe("cooling");
  });
});
