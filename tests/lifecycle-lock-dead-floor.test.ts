import { describe, expect, it } from "vitest";
import { applyHistory, applyObservation, type LifeObs, type LifeState, type Milestone } from "@/lib/logic/lifecycle";
import { LAGGING_LOCKS_SQL } from "@/lib/lifecycle/sync";

const T0 = Date.parse("2026-12-04T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
const base = (p: Partial<LifeObs> = {}): Omit<LifeObs, "now"> => ({
  createdAt: new Date(T0 - 3_600_000), firstSeenAt: at(0), lockedAt: at(10), lockEntryMcap: 27_600, lockEntryConf: 90,
  confidence: 85, mcapUsd: null, peakMcapUsd: null, peakAt: null, volH1: 50_000, volH24: 200_000, volM5: 5_000,
  buysM5: 20, sellsM5: 20, buysH1: 200, sellsH1: 180, sniperBuySol: null, sniperStillHolding: null, ...p,
});
function run(points: [number, number][], p: Partial<LifeObs> = {}): LifeState {
  return applyHistory(points.map(([m, mc]) => ({ ...base(p), now: at(m), mcapUsd: mc, confidence: p.confidence ?? 70 })));
}
const deadMarks = (s: LifeState) => s.milestones.filter((m) => m.kind === "dead");
const reawakened = (s: LifeState) => s.milestones.some((m) => m.kind === "recovery" && /Re-awakened/.test(m.note ?? ""));

describe("locked tokens: peak-drawdown death only below the lock entry", () => {
  it("Tom: 85% off a $310k peak at $45k (still 1.33x lock) is not dead, and stays cooling at $36.7k with no Re-awakened", () => {
    const s = run([[10, 27_600], [40, 310_000], [80, 45_000], [100, 36_700]]);
    expect(deadMarks(s)).toHaveLength(0);
    expect(s.endedAt).toBeNull();
    expect(s.lifecycleStage).not.toBe("dead");
    expect(["cooling", "survived_dip"]).toContain(s.lifecycleStage);
    expect(s.milestones.some((m) => m.kind === "giveback")).toBe(true);
    expect(reawakened(s)).toBe(false);
    expect(s.drawdownFromPeakPct).toBeGreaterThanOrEqual(85);
    expect(s.currentMcap).toBe(36_700);
  });

  it("SUZY: locked at $19.6k, peaked at $305k, and sitting at $25.8k is not marked dead", () => {
    const s = run([[10, 19_600], [40, 305_000], [80, 25_800]], { lockEntryMcap: 19_600 });
    expect(deadMarks(s)).toHaveLength(0);
    expect(s.lifecycleStage).not.toBe("dead");
    expect(["cooling", "survived_dip"]).toContain(s.lifecycleStage);
    expect(s.milestones.some((m) => m.kind === "giveback")).toBe(true);
    expect(reawakened(s)).toBe(false);
    expect((s.currentMcap ?? 0) / 19_600).toBeGreaterThan(1);
  });

  it("a token stored dead from an above-lock 85% drop leaves dead on the next tick, as cooling or giveback, with no Re-awakened", () => {
    const live = run([[10, 27_600], [40, 310_000], [80, 45_000]]);
    const stale: LifeState = {
      ...live,
      lifecycleStage: "dead",
      endedAt: at(80).toISOString(),
      milestones: [
        ...live.milestones,
        { kind: "dead", at: at(80).toISOString(), confidence: 70, mcapUsd: 45_000, note: "MC −85% off peak" } satisfies Milestone,
      ],
    };
    const next = applyObservation(stale, { ...base(), now: at(100), mcapUsd: 36_700, confidence: 70 });
    expect(next.lifecycleStage).not.toBe("dead");
    expect(["cooling", "survived_dip"]).toContain(next.lifecycleStage);
    expect(reawakened(next)).toBe(false);
    // The stale dead mark is still in memory, but the live stage is no longer dead.
    expect(next.milestones.some((m) => m.kind === "dead")).toBe(true);
  });

  it("a locked token that is 85% off peak and below the lock entry is still dead", () => {
    const s = run([[10, 27_600], [40, 310_000], [80, 20_000]]);
    const d = deadMarks(s);
    expect(d).toHaveLength(1);
    expect(d[0]!.mcapUsd).toBe(20_000);
    expect(s.lifecycleStage).toBe("dead");
    expect(reawakened(s)).toBe(false);
  });

  it("under $5k still marks a lock dead even when that is above the lock entry", () => {
    const s = run([[10, 4_000], [40, 30_000], [80, 4_500]], { lockEntryMcap: 4_000 });
    expect(s.lifecycleStage).toBe("dead");
    expect(deadMarks(s).some((m) => m.note === "MC below $5k")).toBe(true);
    expect((s.currentMcap ?? 0)).toBeGreaterThan(4_000);
  });

  it("an unlocked token is unchanged: 85% off peak still marks it dead", () => {
    const s = run([[0, 80_000], [40, 310_000], [80, 45_000]], {
      lockedAt: null, lockEntryMcap: null, lockEntryConf: null, firstSeenAt: at(0),
    });
    expect(deadMarks(s)).toHaveLength(1);
    expect(s.lifecycleStage).toBe("dead");
  });

  it("an unlocked token with 75% drawdown and dead volume is still dead", () => {
    const s = applyHistory([
      { ...base({ lockedAt: null, lockEntryMcap: null, lockEntryConf: null }), now: at(0), mcapUsd: 80_000, confidence: 81, volH1: 8_000, volH24: 10_000 },
      { ...base({ lockedAt: null, lockEntryMcap: null, lockEntryConf: null }), now: at(60), mcapUsd: 15_000, confidence: 40, volH1: 80, volM5: 10, buysM5: 0, sellsM5: 1 },
    ]);
    expect(s.drawdownFromPeakPct).toBeGreaterThanOrEqual(75);
    expect(s.lifecycleStage).toBe("dead");
    expect(s.endedAt).toBeTruthy();
  });
});

describe("lagging-lock catch-up uses the same below-entry guard", () => {
  it("treats 85% off peak as collapsed only when market cap is also below the lock entry", () => {
    const q = LAGGING_LOCKS_SQL;
    expect(q).toMatch(/last_mcap_usd < 5000/);
    expect(q).toMatch(/last_mcap_usd < COALESCE\(c\.entry_mcap_usd, 0\)\s*AND\s*t\.last_mcap_usd <= 0\.15 \* GREATEST/);
  });
});
