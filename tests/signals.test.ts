import { describe, expect, it } from "vitest";
import { bandFor, decideBuy, decideOpen, decideReentry, dangerLabels } from "@/lib/signals/rules";

const clean = { bundlerRate: 0.05, insiderRate: 0.02, devHoldRate: 0, top10Rate: 0.25, rugRatio: 0.1, buys1h: 40 };
const open = (o: Partial<Parameters<typeof decideOpen>[0]>) => decideOpen({ entryMcap: 40_000, peakMcap: 40_000, mcap: 40_000, confidence: 81, partialTaken: false, gmgn: clean, ...o });

describe("signal rules", () => {
  it("bands and danger labels", () => {
    expect([bandFor(25_000), bandFor(45_000), bandFor(250_000), bandFor(800_000)]).toEqual(["early", "sweet", "late", "conviction"]);
    expect(dangerLabels({ ...clean, bundlerRate: 0.2, top10Rate: 0.5, honeypot: true })).toHaveLength(3);
    expect(dangerLabels(null)).toEqual([]);
  });
  it("buy gates", () => {
    const base = { confidence: 81, mcap: 40_000, lockPeakMcap: 40_000, gmgn: clean, gmgnAgeMinutes: 5 };
    expect(decideBuy(base).ok).toBe(true);
    expect(decideBuy({ ...base, gmgn: { ...clean, insiderRate: 0.25 } }).ok).toBe(false);
    expect(decideBuy({ ...base, gmgnAgeMinutes: 60 }).ok).toBe(false);
    expect(decideBuy({ ...base, mcap: 22_000 }).ok).toBe(false); // 45% off lock peak
    expect(decideBuy({ ...base, gmgn: { ...clean, buys1h: 0 } }).ok).toBe(false);
    expect(decideBuy({ ...base, mcap: 51_000_000 }).ok).toBe(false);
  });
  it("partial targets by band, exits, hold through cooldown", () => {
    expect(open({ mcap: 70_000, peakMcap: 70_000 }).type).toBe("HOLD"); // sweet band needs +80%
    expect(open({ mcap: 72_000, peakMcap: 72_000 }).type).toBe("TAKE_PARTIAL");
    expect(open({ entryMcap: 20_000, mcap: 30_000, peakMcap: 30_000 }).type).toBe("TAKE_PARTIAL"); // +50%
    expect(open({ entryMcap: 300_000, mcap: 390_000, peakMcap: 390_000 }).type).toBe("TAKE_PARTIAL"); // +30%
    expect(open({ entryMcap: 800_000, mcap: 1_040_000, peakMcap: 1_040_000 }).type).toBe("TAKE_PARTIAL"); // conviction uses late +30%
    expect(open({ mcap: 50_000, peakMcap: 70_000, confidence: 78 }).type).toBe("HOLD"); // 28.6% pullback, conf ok
    expect(open({ mcap: 45_000, peakMcap: 70_000, confidence: 78 }).type).toBe("EXIT"); // >35% trail
    expect(open({ confidence: 71 }).type).toBe("EXIT");
    expect(open({ mcap: 26_000 }).type).toBe("EXIT"); // -35% stop
    expect(open({ entryMcap: 300_000, mcap: 310_000, peakMcap: 400_000 }).type).toBe("EXIT"); // late trail 20%
    expect(open({ gmgn: { ...clean, bundlerRate: 0.3 } }).type).toBe("EXIT");
  });
  it("re-entry", () => {
    const base = { confidence: 82, mcap: 30_000, postExitHigh: 40_000, postExitLow: 22_000, minutesSinceExit: 30, entries24h: 1, gmgn: clean };
    expect(decideReentry(base).ok).toBe(true); // bounced 36% off low
    expect(decideReentry({ ...base, entries24h: 2 }).ok).toBe(false);
    expect(decideReentry({ ...base, confidence: 79 }).ok).toBe(false);
    expect(decideReentry({ ...base, mcap: 24_000 }).ok).toBe(false);
  });
});
