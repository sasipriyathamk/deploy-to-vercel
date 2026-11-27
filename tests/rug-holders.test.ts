import { describe, expect, it } from "vitest";
import { parseRugReport, top10ExclLp } from "@/lib/market";

const report = {
  score_normalised: 5,
  rugged: false,
  graphInsidersDetected: 126,
  risks: [],
  markets: [
    { pubkey: "Pool111111111111111111111111111111111111111", marketType: "meteora", liquidityA: "Vault11111111111111111111111111111111111111" },
  ],
  topHolders: [
    { address: "Pool111111111111111111111111111111111111111", pct: 22, label: "Meteora pool" },
    { address: "Hold11111111111111111111111111111111111111", pct: 18 },
    { address: "Hold21111111111111111111111111111111111111", pct: 12 },
    { address: "Hold31111111111111111111111111111111111111", pct: 9 },
    { address: "Hold41111111111111111111111111111111111111", pct: 8 },
    { address: "Vault11111111111111111111111111111111111111", pct: 7, label: "LP vault" },
    { address: "Hold51111111111111111111111111111111111111", pct: 6 },
  ],
};

describe("RugCheck top-10 excluding LP", () => {
  it("drops pool and vault accounts and sums the remaining holders", () => {
    expect(top10ExclLp(report)).toBe(53);
    const parsed = parseRugReport(report);
    expect(parsed.topHolderPct).toBe(53);
    expect(parsed.top10Pct).toBe(53);
    expect(parsed.graphInsiders).toBe(126);
    expect(parsed.insiderNetwork).toBe(true);
  });

  it("returns null when the summary payload has no holders", () => {
    expect(parseRugReport({ score_normalised: 1, risks: [], rugged: false }).topHolderPct).toBeNull();
  });
});
