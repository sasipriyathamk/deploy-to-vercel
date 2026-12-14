import { it, expect } from "vitest";
import { parseReport } from "@/lib/ui/deepnets-report";
import { dnScore } from "@/lib/desk/quality";
it("separates Kitchen exposure from concentration", () => {
  const r = parseReport(
    "RISKY\n· 4 risks\n382\nHolders\n16.9%\nTop holder\n38.6%\nTop 10\n17.0% / 2\nTop network\n15.4% of supply held by wallets tagged as ruggers\nLiquidity ok: pump.fun",
  )!;
  expect(r).toMatchObject({
    topHolder: 16.9,
    top10: 38.6,
    network: 17,
    tagged: 15.4,
    holders: 382,
    risks: 4,
  });
  expect(dnScore({ ...r, walletSupplyPct: r.tagged })).toBe(68);
  expect(parseReport("")).toBeNull();
  expect(parseReport("CLEAN")?.safeLiquidity).toBeNull();
});
