import { describe, expect, it } from "vitest";
import { capTierOf, scoreToken, type ScoreInput } from "@/lib/logic/score";

const now = new Date("2026-11-09T12:00:00Z");

const base: ScoreInput = {
  liqUsd: null, volM5: null, volH1: null, volH24: null,
  buysM5: null, sellsM5: null, buysH1: null, sellsH1: null,
  topHolderPct: null, mintRevoked: null, freezeRevoked: null, rugcheckNormalised: null,
  entryAt: null, now, venue: null, graduated: false,
  lastPriceUsd: null, athPriceUsd: null,
};

describe("cap-tier scoring", () => {
  it("picks low / mid / high from live MC, falling back to entry MC", () => {
    expect(capTierOf(30_000)).toBe("low");
    expect(capTierOf(80_000)).toBe("mid");
    expect(capTierOf(499_999)).toBe("mid");
    expect(capTierOf(500_000)).toBe("high");
    expect(capTierOf(null, 40_000)).toBe("low");
    expect(capTierOf(null, null)).toBe("mid");
  });

  it("starts at 50, gives unknown data the benefit of the doubt, and has no sniperHold", () => {
    const score = scoreToken(base);
    expect(score.base).toBe(50);
    expect(score.holders).toBe(5);
    expect(score.rugcheck).toBe(4);
    expect(score.capTier).toBe("mid");
    expect(score.postEntry).toBe(0);
    expect(score).not.toHaveProperty("sniperHold");
    expect(score.total).toBeGreaterThanOrEqual(50);
    expect(score.total).toBeLessThanOrEqual(100);
  });

  it("does not crush a healthy low cap on a normal -30% wick with buyers still active", () => {
    const healthy = scoreToken({
      ...base,
      mcUsd: 30_000, liqUsd: 8_000, volM5: 1_200, volH1: 18_000,
      buysM5: 12, sellsM5: 8, buysH1: 40, sellsH1: 28,
      lastPriceUsd: 0.7, athPriceUsd: 1, topHolderPct: 18,
      mintRevoked: true, freezeRevoked: true, rugcheckNormalised: 20,
      venue: "pump.fun",
    });
    expect(healthy.capTier).toBe("low");
    expect(healthy.drawdown).toBeGreaterThanOrEqual(-2);
    expect(healthy.total).toBeGreaterThanOrEqual(70);
  });

  it("does not let two stray 5m sells swing a low-cap score 5–10 points when 1h flow is healthy", () => {
    const shared = {
      ...base,
      mcUsd: 35_000, liqUsd: 7_000, volM5: 800, volH1: 12_000,
      buysH1: 50, sellsH1: 40,
      topHolderPct: 22, mintRevoked: true, freezeRevoked: true, rugcheckNormalised: 25,
    };
    const balanced = scoreToken({ ...shared, buysM5: 10, sellsM5: 9 });
    const spike = scoreToken({ ...shared, buysM5: 2, sellsM5: 8 });
    expect(balanced.capTier).toBe("low");
    expect(Math.abs(balanced.buyPressure - spike.buyPressure)).toBeLessThanOrEqual(4);
    expect(Math.abs(balanced.total - spike.total)).toBeLessThanOrEqual(4);
  });

  it("grades a $10k book on a $1M high cap as thin, not as full points", () => {
    const high = scoreToken({
      ...base,
      mcUsd: 1_000_000, liqUsd: 10_000, volM5: 2_000, volH1: 25_000, volH24: 200_000,
      buysM5: 8, sellsM5: 7, buysH1: 30, sellsH1: 28,
      topHolderPct: 50,
    });
    expect(high.capTier).toBe("high");
    expect(high.liquidity).toBeLessThan(4);
  });

  it("rewards mid-cap two-sided flow and venue quality", () => {
    const mid = scoreToken({
      ...base,
      mcUsd: 200_000, liqUsd: 25_000, volM5: 3_000, volH1: 30_000,
      buysM5: 20, sellsM5: 16, buysH1: 60, sellsH1: 50,
      venue: "raydium", graduated: true, topHolderPct: 18,
      mintRevoked: true, freezeRevoked: true, rugcheckNormalised: 15,
    });
    expect(mid.capTier).toBe("mid");
    expect(mid.buyPressure).toBeGreaterThanOrEqual(4);
    expect(mid.venue).toBe(5);
    expect(mid.total).toBeGreaterThanOrEqual(75);
  });

  it("caps a dead locked token's live score and never uses wallet hold", () => {
    const live = scoreToken({
      ...base,
      mcUsd: 4_000, liqUsd: 400, volM5: 10, volH1: 80,
      buysM5: 0, sellsM5: 2, buysH1: 1, sellsH1: 4,
      locked: true, lifecycleStage: "dead",
      lastPriceUsd: 0.1, athPriceUsd: 1, entryMcUsd: 30_000,
    });
    expect(live.capTier).toBe("low");
    expect(live.postEntry).toBeLessThanOrEqual(-12);
    expect(live.total).toBeLessThan(60);
    expect(JSON.stringify(live)).not.toMatch(/sniper/i);
  });

  it("rewards post-entry volume expansion and survived-dip structure", () => {
    const expanding = scoreToken({
      ...base,
      mcUsd: 40_000, liqUsd: 8_000, volM5: 2_000, volH1: 15_000,
      buysM5: 14, sellsM5: 10, buysH1: 40, sellsH1: 30,
      locked: true, lifecycleStage: "survived_dip",
      recentVolM5: [400, 500, 1500, 2000],
    });
    expect(expanding.postEntry).toBeGreaterThanOrEqual(5);
  });

  it("clamps to 0-100 and punishes an 80%+ high-cap drawdown tightly", () => {
    const dumped = scoreToken({
      ...base,
      mcUsd: 800_000, liqUsd: 0, volM5: 0, volH1: 0,
      buysM5: 0, sellsM5: 10, buysH1: 0, sellsH1: 10,
      topHolderPct: 90, mintRevoked: false, freezeRevoked: false, rugcheckNormalised: 95,
      lastPriceUsd: 0.1, athPriceUsd: 1, venue: "pump.fun",
    });
    expect(dumped.capTier).toBe("high");
    expect(dumped.drawdown).toBeLessThanOrEqual(-10);
    expect(dumped.total).toBeGreaterThanOrEqual(0);
    expect(dumped.total).toBeLessThanOrEqual(100);
  });
});
