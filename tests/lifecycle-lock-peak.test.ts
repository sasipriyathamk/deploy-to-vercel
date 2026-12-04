import { describe, expect, it } from "vitest";
import { withLockPeak } from "@/lib/lifecycle/sync";
import type { LifeObs } from "@/lib/logic/lifecycle";

const o = (iso: string, mcapUsd: number, confidence: number): LifeObs => ({
  now: new Date(iso), createdAt: null, firstSeenAt: null, lockedAt: null, lockEntryMcap: null, lockEntryConf: null,
  confidence, mcapUsd, peakMcapUsd: null, peakAt: null, volH1: null, volH24: null, volM5: null, buysM5: null, sellsM5: null,
  buysH1: null, sellsH1: null, sniperBuySol: null, sniperStillHolding: null,
});

describe("lock peak replay", () => {
  const hist = [o("2026-12-04T10:00:00Z", 20_000, 82), o("2026-12-04T10:20:00Z", 30_000, 84)];
  it("inserts the stored lock peak at its own time, carrying the previous confidence", () => {
    const out = withLockPeak(hist, 50_000, new Date("2026-12-04T10:10:00Z"), new Date("2026-12-04T11:00:00Z"));
    expect(out.map((x) => x.mcapUsd)).toEqual([20_000, 50_000, 30_000]);
    expect(out[1]!.confidence).toBe(82);
  });
  it("never inserts a future peak", () => {
    expect(withLockPeak(hist, 50_000, new Date("2026-12-04T12:00:00Z"), new Date("2026-12-04T11:00:00Z"))).toBe(hist);
  });
});
