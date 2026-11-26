import { describe, expect, it } from "vitest";
import {
  applyHistory,
  applyObservation,
  archetypeLabel,
  classifyArchetype,
  emptyLifeState,
  flowTag,
  volumeWakeupX,
  walletConviction,
  cardThesis,
  buildThesis,
  convictionLabel,
  sortMilestones,
  type LifeObs,
} from "@/lib/logic/lifecycle";

const t = (iso: string) => new Date(iso);
const obs = (p: Partial<LifeObs> & { now: Date }): LifeObs => ({
  createdAt: null, firstSeenAt: null, lockedAt: null, lockEntryMcap: null, lockEntryConf: null,
  confidence: null, mcapUsd: null, peakMcapUsd: null, peakAt: null, volH1: null, volH24: null, volM5: null,
  buysM5: null, sellsM5: null, buysH1: null, sellsH1: null, sniperBuySol: null, sniperStillHolding: null, ...p,
});

describe("lifecycle intelligence", () => {
  it("keeps a named archetype when age hours are missing", () => {
    expect(archetypeLabel("unknown", null)).toBe("Age unknown");
    expect(archetypeLabel("revival", null)).toBe("Revival");
    expect(archetypeLabel("young", 2 * 24)).toBe("Young 2d");
    expect(archetypeLabel("revival", 53 * 24)).toBe("Revival 53d");
  });

  it("classifies age without guessing", () => {
    const now = t("2026-11-26T12:00:00Z");
    expect(classifyArchetype(null, now).archetype).toBe("unknown");
    expect(classifyArchetype(t("2026-11-26T06:00:00Z"), now).archetype).toBe("fresh");
    expect(classifyArchetype(t("2026-11-10T12:00:00Z"), now).archetype).toBe("young");
    expect(classifyArchetype(t("2026-06-01T12:00:00Z"), now)).toMatchObject({ archetype: "revival" });
  });

  it("flags a 5x volume wake-up only when 24h volume is meaningful", () => {
    expect(volumeWakeupX(500, 1_200)).toBeCloseTo(10);
    expect(volumeWakeupX(500, 200)).toBeNull();
    expect(volumeWakeupX(null, 5_000)).toBeNull();
  });

  it("labels wallet size and two-sided vs sell-pressure flow", () => {
    expect(walletConviction(0.1)).toBe("probe");
    expect(walletConviction(1)).toBe("normal");
    expect(walletConviction(3.2)).toBe("conviction");
    expect(flowTag(4, 4, 20, 18)).toBe("two_sided");
    expect(flowTag(1, 8, 5, 20)).toBe("sell_pressure");
    expect(flowTag(10, 0, 12, 0)).toBe("one_sided");
  });

  it("keeps faded locks in memory and records dip then recovery waves", () => {
    const created = t("2026-06-01T00:00:00Z");
    const first = t("2026-11-26T08:00:00Z");
    const lock = t("2026-11-26T09:00:00Z");
    const s0 = applyObservation(emptyLifeState(), obs({
      now: lock, createdAt: created, firstSeenAt: first, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 100_000, confidence: 81, mcapUsd: 100_000, peakMcapUsd: 100_000,
      sniperBuySol: 3.2, sniperStillHolding: true, buysH1: 20, sellsH1: 18, volH1: 8_000, volH24: 12_000,
    }));
    expect(s0.archetype).toBe("revival");
    expect(s0.lifecycleStage).toBe("active");
    expect(s0.milestones.map((m) => m.kind)).toEqual(["first_seen", "conf80_lock"]);
    expect(s0.volWakeup).toBe(true);

    const s1 = applyObservation(s0, obs({
      now: t("2026-11-26T10:00:00Z"), createdAt: created, firstSeenAt: first, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 100_000, confidence: 70, mcapUsd: 70_000, peakMcapUsd: 100_000,
      sniperBuySol: 3.2, sniperStillHolding: true, buysH1: 8, sellsH1: 20, volH1: 2_000, volH24: 12_000,
    }));
    expect(s1.milestones.some((m) => m.kind === "dip")).toBe(true);
    expect(s1.lifecycleStage).toBe("cooling");

    const s2 = applyObservation(s1, obs({
      now: t("2026-11-26T11:00:00Z"), createdAt: created, firstSeenAt: first, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 100_000, confidence: 82, mcapUsd: 90_000, peakMcapUsd: 100_000,
      sniperBuySol: 3.2, sniperStillHolding: true, buysH1: 20, sellsH1: 16, volH1: 4_000, volH24: 12_000,
    }));
    expect(s2.dipRecoveries).toBe(1);
    expect(s2.waveCount).toBe(2);
    expect(s2.lifecycleStage).toBe("survived_dip");
    expect(s2.maxDrawdownSurvivedPct).toBeGreaterThanOrEqual(25);
  });

  it("marks dead after a deep drawdown with dead volume", () => {
    const created = t("2026-11-26T00:00:00Z");
    const hist: LifeObs[] = [
      obs({ now: t("2026-11-26T01:00:00Z"), createdAt: created, firstSeenAt: t("2026-11-26T01:00:00Z"), confidence: 81, mcapUsd: 80_000, peakMcapUsd: 80_000, volH1: 8_000, volH24: 10_000, buysH1: 30, sellsH1: 20 }),
      obs({ now: t("2026-11-26T06:00:00Z"), createdAt: created, firstSeenAt: t("2026-11-26T01:00:00Z"), confidence: 40, mcapUsd: 15_000, peakMcapUsd: 80_000, volH1: 80, volM5: 10, buysM5: 0, sellsM5: 1, buysH1: 1, sellsH1: 2 }),
    ];
    const s = applyHistory(hist);
    expect(s.drawdownFromPeakPct).toBeGreaterThanOrEqual(75);
    expect(s.lifecycleStage).toBe("dead");
    expect(s.endedAt).toBeTruthy();
  });

  it("never labels Knee buys as Probe, Normal, or Conviction", () => {
    expect(convictionLabel("probe", 0.13)).toBe("0.13 SOL");
    expect(convictionLabel("conviction", 3.2)).toBe("3.20 SOL");
    const s = { ...emptyLifeState(), sniperBuySol: 0.13, walletHold: "holding" as const, walletConviction: "probe" as const, flow: "two_sided" as const, volWakeup: true, volWakeupX: 5, archetype: "revival" as const, ageHours: 53 * 24, lifecycleStage: "survived_dip" as const, waveCount: 2 };
    const card = cardThesis(s);
    const full = buildThesis(s);
    expect(card).toContain("Knee 0.13 SOL");
    expect(card).toContain("Holding");
    expect(card).toContain("vol wake-up");
    for (const text of [card, full, convictionLabel("probe", 0.13)]) {
      expect(text).not.toMatch(/Probe|Normal|Conviction/);
    }
  });

  it("keeps milestones in chronological order even when a later lock is recorded first", () => {
    const created = t("2026-06-01T00:00:00Z");
    const first = t("2026-11-26T07:37:00Z"); // 13:07 IST
    const lockAt = t("2026-11-26T11:05:00Z"); // 16:35 IST
    const hist: LifeObs[] = [
      obs({ now: first, createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 20_000, confidence: 81, mcapUsd: 20_000, peakMcapUsd: 20_000, volH1: 4_000, volH24: 8_000, buysH1: 20, sellsH1: 16 }),
      obs({ now: t("2026-11-26T07:55:00Z"), createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 20_000, confidence: 70, mcapUsd: 14_000, peakMcapUsd: 20_000, volH1: 2_000, volH24: 8_000, buysH1: 8, sellsH1: 20 }),
      obs({ now: t("2026-11-26T09:35:00Z"), createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 20_000, confidence: 82, mcapUsd: 18_000, peakMcapUsd: 20_000, volH1: 3_000, volH24: 8_000, buysH1: 18, sellsH1: 14 }),
      obs({ now: lockAt, createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 20_000, confidence: 83, mcapUsd: 19_000, peakMcapUsd: 20_000, volH1: 3_000, volH24: 8_000, buysH1: 18, sellsH1: 14 }),
    ];
    const s = applyHistory(hist);
    const times = s.milestones.map((m) => Date.parse(m.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const kinds = s.milestones.map((m) => m.kind);
    expect(kinds[0]).toBe("first_seen");
    expect(kinds.indexOf("conf80_lock")).toBeGreaterThan(kinds.lastIndexOf("dip") >= 0 ? kinds.indexOf("dip") : 0);
    expect(kinds.indexOf("conf80_lock")).toBeGreaterThan(kinds.indexOf("first_seen"));
    // lock at 16:35 IST sits after the 13:25 dip / 15:05 recovery
    const lockIdx = s.milestones.findIndex((m) => m.kind === "conf80_lock");
    const dipIdx = s.milestones.findIndex((m) => m.kind === "dip");
    expect(dipIdx).toBeGreaterThanOrEqual(0);
    expect(lockIdx).toBeGreaterThan(dipIdx);
    const shuffled = sortMilestones([s.milestones[lockIdx], s.milestones[0], s.milestones[dipIdx]].filter(Boolean));
    expect(shuffled.map((m) => m.kind)).toEqual(["first_seen", "dip", "conf80_lock"]);
  });
  it("does not log a Dip at lock time against a future peak during history replay", () => {
    const created = t("2026-11-26T07:00:00Z");
    const first = t("2026-11-26T08:00:00Z"); // 13:30 IST
    const lockAt = t("2026-11-26T08:35:00Z"); // 14:05 IST
    const peakAt = t("2026-11-26T11:24:00Z"); // 16:54 IST
    const hist: LifeObs[] = [
      obs({ now: first, createdAt: created, firstSeenAt: first, mcapUsd: 20_000, confidence: 70, peakMcapUsd: 45_630 }),
      obs({ now: lockAt, createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 24_360, mcapUsd: 24_360, confidence: 81, peakMcapUsd: 45_630, peakAt }),
      obs({ now: peakAt, createdAt: created, firstSeenAt: first, lockedAt: lockAt, lockEntryConf: 81, lockEntryMcap: 24_360, mcapUsd: 45_630, confidence: 84, peakMcapUsd: 45_630, peakAt }),
    ];
    const s = applyHistory(hist);
    const kinds = s.milestones.map((m) => m.kind);
    expect(kinds.filter((k) => k === "conf80_lock")).toHaveLength(1);
    const lock = s.milestones.find((m) => m.kind === "conf80_lock")!;
    const dipsAtLock = s.milestones.filter((m) => m.kind === "dip" && m.at === lock.at);
    expect(dipsAtLock).toHaveLength(0);
    expect(s.peakMc).toBeCloseTo(45_630, 0);
    const peaks = s.milestones.filter((m) => m.kind === "new_peak");
    expect(peaks.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...peaks.map((m) => m.mcapUsd ?? 0))).toBeCloseTo(45_630, 0);
    // timestamps strictly chronological
    const times = s.milestones.map((m) => Date.parse(m.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("does not mark Recovery just because confidence recrosses 80 at a lower MC", () => {
    const created = t("2026-11-26T00:00:00Z");
    const lock = t("2026-11-26T01:00:00Z");
    const s0 = applyObservation(emptyLifeState(), obs({
      now: lock, createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 81, mcapUsd: 24_360, peakMcapUsd: 24_360,
    }));
    const s1 = applyObservation(s0, obs({
      now: t("2026-11-26T01:20:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 77, mcapUsd: 24_360, peakMcapUsd: 45_630,
    }));
    // Force an MC dip vs a running peak that has actually printed
    const sPeak = applyObservation(s0, obs({
      now: t("2026-11-26T01:10:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 84, mcapUsd: 45_630, peakMcapUsd: 45_630,
    }));
    const sDip = applyObservation(sPeak, obs({
      now: t("2026-11-26T01:20:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 77, mcapUsd: 24_360, peakMcapUsd: 45_630,
    }));
    expect(sDip.milestones.some((m) => m.kind === "dip")).toBe(true);
    const sFake = applyObservation(sDip, obs({
      now: t("2026-11-26T01:25:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 81, mcapUsd: 24_050, peakMcapUsd: 45_630,
    }));
    const rec = sFake.milestones.filter((m) => m.kind === "recovery");
    expect(rec).toHaveLength(0);
    expect(sFake.dipRecoveries).toBe(0);

    const sReal = applyObservation(sDip, obs({
      now: t("2026-11-26T01:40:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 24_360, confidence: 82, mcapUsd: 40_000, peakMcapUsd: 45_630,
    }));
    expect(sReal.milestones.some((m) => m.kind === "recovery")).toBe(true);
    const recovery = sReal.milestones.find((m) => m.kind === "recovery")!;
    const dip = sReal.milestones.find((m) => m.kind === "dip")!;
    expect((recovery.mcapUsd ?? 0)).toBeGreaterThan(dip.mcapUsd ?? 0);
  });

  it("marks a token dead below $5k MC and only re-awakens on a fresh wallet buy after death once MC recovers", () => {
    const created = t("2026-11-26T00:00:00Z");
    const lock = t("2026-11-26T01:00:00Z");
    const deadAt = t("2026-11-26T03:00:00Z");
    const s0 = applyObservation(emptyLifeState(), obs({
      now: lock, createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 30_000, confidence: 81, mcapUsd: 30_000,
    }));
    const sDead = applyObservation(s0, obs({
      now: deadAt, createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 30_000, confidence: 40, mcapUsd: 4_200,
    }));
    expect(sDead.lifecycleStage).toBe("dead");
    expect(sDead.milestones.some((m) => m.kind === "dead" && m.note === "MC below $5k")).toBe(true);

    // MC still below $5k even with a later wallet buy — stay dead
    const stillDown = applyObservation(sDead, obs({
      now: t("2026-11-26T04:00:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 30_000, confidence: 50, mcapUsd: 4_800,
      latestWalletBuyAt: t("2026-11-26T03:30:00Z"),
    }));
    expect(stillDown.lifecycleStage).toBe("dead");

    // MC recovers without a new wallet buy — stay dead
    const noBuy = applyObservation(sDead, obs({
      now: t("2026-11-26T04:00:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 30_000, confidence: 70, mcapUsd: 8_000,
    }));
    expect(noBuy.lifecycleStage).toBe("dead");

    // Fresh buy after death AND MC back above $5k — re-awaken
    const woke = applyObservation(sDead, obs({
      now: t("2026-11-26T04:10:00Z"), createdAt: created, firstSeenAt: lock, lockedAt: lock,
      lockEntryConf: 81, lockEntryMcap: 30_000, confidence: 72, mcapUsd: 9_000,
      latestWalletBuyAt: t("2026-11-26T04:05:00Z"),
    }));
    expect(woke.lifecycleStage).not.toBe("dead");
    expect(woke.milestones.some((m) => m.kind === "recovery" && (m.note ?? "").includes("Re-awakened"))).toBe(true);
  });
});

