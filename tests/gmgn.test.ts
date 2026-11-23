import { describe, expect, it } from "vitest";
import { metricsFromInfo, metricsFromRank, snapshot, tagsFor } from "@/lib/gmgn/scores";

describe("gmgn scores", () => {
  it("scores a rank row continuously and tags landmines", () => {
    const row = { address: "x", price: 0.0001, market_cap: 50000, volume: 80000, liquidity: 12000, holder_count: 600,
      top_10_holder_rate: 0.4, renounced_mint: 1, renounced_freeze_account: 1, rug_ratio: 0.5, bundler_rate: 0.35,
      dev_team_hold_rate: 0.12, smart_degen_count: 3, renowned_count: 1, price_change_percent5m: 10, price_change_percent1h: 60,
      buys: 600, sells: 400, swaps: 1000, is_honeypot: 0, launchpad_platform: "Pump.fun", creation_timestamp: 1795198529 };
    const s = snapshot(metricsFromRank(row));
    for (const v of [s.safety, s.momentum, s.flow]) expect(v).toBeGreaterThanOrEqual(0);
    expect(s.safety).toBeLessThan(snapshot(metricsFromRank({ ...row, rug_ratio: 0, bundler_rate: 0 })).safety);
    const labels = tagsFor(s, true).map((t) => t.label);
    expect(labels).toEqual(expect.arrayContaining(["Late $200k–$500k", "Rug 50%", "Bot 35%", "Dev 12%", "Top10 40%", "SM 3", "KOL 1"]));
    expect(tagsFor(s, true, true).map((t) => t.label)).toEqual(expect.arrayContaining(["Conviction $500k–$50M"]));
    expect(tagsFor(s, true, true).map((t) => t.label)).not.toContain("Late $200k–$500k");
    expect(snapshot(metricsFromRank({ ...row, is_honeypot: 1 })).safety).toBe(0);
  });
  it("handles token info bodies and empty input without throwing", () => {
    const info = { price: { price: "0.00002", price_5m: "0.00001", price_1h: "0.00004", buys_1h: 10, sells_1h: 30, volume_1h: "5000" },
      circulating_supply: "1000000000", stat: { holder_count: 50, top_bundler_trader_percentage: "0.2", creator_created_count: 30 },
      wallet_tags_stat: { smart_wallets: 2, renowned_wallets: 0 } };
    const m = metricsFromInfo(info, { mintRevoked: true, freezeRevoked: false });
    expect(m.mcapUsd).toBeCloseTo(20000);
    expect(m.change5m).toBeCloseTo(100);
    expect(tagsFor(m, false).map((t) => t.label)).toEqual(expect.arrayContaining(["Serial dev 30", "Freeze open"]));
    expect(() => snapshot(metricsFromInfo({}))).not.toThrow();
  });
});
