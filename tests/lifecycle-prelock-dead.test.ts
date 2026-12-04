import { describe, expect, it } from "vitest";
import { applyHistory, applyObservation, lastDeadAt, type LifeObs, type LifeState, type Milestone } from "@/lib/logic/lifecycle";
import { LAGGING_LOCKS_SQL } from "@/lib/lifecycle/sync";

const T0 = Date.parse("2026-12-04T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);
const base = (p: Partial<LifeObs> = {}): Omit<LifeObs, "now"> => ({
  createdAt: new Date(T0 - 3_600_000), firstSeenAt: at(0), lockedAt: at(30), lockEntryMcap: 37_000, lockEntryConf: 90,
  confidence: 85, mcapUsd: null, peakMcapUsd: null, peakAt: null, volH1: 50_000, volH24: 200_000, volM5: 5_000,
  buysM5: 20, sellsM5: 20, buysH1: 200, sellsH1: 180, sniperBuySol: null, sniperStillHolding: null, ...p,
});
function run(points: [number, number][], p: Partial<LifeObs> = {}): LifeState {
  return applyHistory(points.map(([m, mc]) => ({ ...base(p), now: at(m), mcapUsd: mc, confidence: 85 })));
}
const kinds = (s: LifeState) => s.milestones.map((m) => m.kind);
const deadMarks = (s: LifeState) => s.milestones.filter((m) => m.kind === "dead");

describe("dead marks and the lock", () => {
  it("a tiny launch under $5k before the lock gets no dead mark, and the locked run is not 'Re-awakened'", () => {
    const s = run([[0, 3_000], [10, 2_900], [20, 6_000], [30, 37_000], [40, 150_000], [50, 120_000]]);
    expect(deadMarks(s)).toHaveLength(0);
    expect(s.endedAt).toBeNull();
    expect(s.milestones.some((m) => m.kind === "recovery" && /Re-awakened/.test(m.note ?? ""))).toBe(false);
    expect(s.lifecycleStage).not.toBe("dead");
  });

  it("a stored pre-lock dead mark is ignored by the in-force check and by a live wallet-buy wake-up", () => {
    const pre: Milestone = { kind: "dead", at: at(5).toISOString(), confidence: 70, mcapUsd: 2_992, note: "MC below $5k" };
    expect(lastDeadAt([pre], at(30).getTime())).toBeNull();
    expect(lastDeadAt([pre])).toBe(pre.at);
    const stale = { ...run([[30, 37_000], [40, 150_000]]), milestones: [pre, ...run([[30, 37_000], [40, 150_000]]).milestones], endedAt: pre.at };
    const live = applyObservation(stale, { ...base(), now: at(60), mcapUsd: 120_000, latestWalletBuyAt: at(55) });
    expect(live.milestones.some((m) => m.kind === "recovery" && /Re-awakened/.test(m.note ?? ""))).toBe(false);
    expect(live.endedAt).toBeNull();
    expect(live.lifecycleStage).not.toBe("dead");
  });

  it("a token that dies after the lock gets its dead mark even if it was 'dead' before the lock", () => {
    const s = run([[0, 3_000], [10, 2_900], [30, 37_000], [40, 60_000], [50, 20_000], [60, 8_000], [70, 3_500]]);
    const d = deadMarks(s);
    expect(d).toHaveLength(1);
    expect(Date.parse(d[0]!.at)).toBeGreaterThanOrEqual(at(30).getTime());
    expect(d[0]!.mcapUsd).toBe(8_000); // 87% off the $60k peak
    expect(s.lifecycleStage).toBe("dead");
  });

  it("a token that recovers after a real post-lock death still records the recovery and can die again", () => {
    const s = run([[30, 37_000], [40, 60_000], [50, 4_000], [60, 5_500], [70, 58_000], [80, 3_000]]);
    expect(kinds(s).filter((k) => k === "dead")).toHaveLength(2);
    expect(kinds(s)).toContain("recovery");
    expect(s.lifecycleStage).toBe("dead");
  });

  it("a token dead before the lock but healthy after it is not dead", () => {
    const s = run([[0, 2_000], [20, 4_000], [30, 37_000], [40, 60_000], [50, 58_000], [60, 61_000]]);
    expect(deadMarks(s)).toHaveLength(0);
    expect(["active", "survived_dip", "cooling"]).toContain(s.lifecycleStage);
    expect(s.lifecycleStage).not.toBe("dead");
  });

  it("an unlocked token is unchanged: it can still be marked dead", () => {
    const s = run([[0, 30_000], [10, 3_000]], { lockedAt: null, lockEntryMcap: null, lockEntryConf: null });
    expect(deadMarks(s)).toHaveLength(1);
    expect(s.lifecycleStage).toBe("dead");
  });
});

describe("lagging-lock catch-up order", () => {
  it("puts collapsed locks that are not stored as dead first, then pre-lock-dead rows, then oldest", () => {
    const q = LAGGING_LOCKS_SQL;
    const order = q.slice(q.indexOf("ORDER BY"));
    expect(order.indexOf("f.collapsed AND l.stage IS DISTINCT FROM 'dead' THEN 0")).toBeGreaterThan(-1);
    expect(order.indexOf("f.pre_lock_dead THEN 1")).toBeGreaterThan(order.indexOf("THEN 0"));
    expect(order.indexOf("l.updated_at ASC NULLS FIRST")).toBeGreaterThan(order.indexOf("THEN 1"));
    expect(q).toMatch(/LIMIT 40/);
  });
});
