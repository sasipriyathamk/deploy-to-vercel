import { expect, it } from "vitest";
import { deepnetsCaptureDraft } from "../src/lib/ui/deepnets-capture";
const mint = "AejoXuZM4ATs1bv2wk8iKiBUKNoBnxnnS4bzUDPxpump";
const url = "https://deepnets.ai/token/" + mint;
const base = { mint, url, visibleMintConfirmed: true, capturedAt: "2026-12-18T15:30:00Z" };
// Factual fields transcribed from the public browser capture; no proprietary narrative.
const text = "Clean\nAnalysis from\n2d ago\n989\nHOLDERS\n3.1%\nTOP HOLDER\nHOLDER GRAPH\n23.3%\nTOP 10\n3.2% / 4\nTOP NETWORK\nSafety details\nAnalyzed 2d ago\nSocial Research\nNo social research has been run for this token yet.\nLiquidity ok: pump.fun";
it("parses the observed CONCENTRIC page but marks its staleness and missing social", () => {
  const result = deepnetsCaptureDraft({ ...base, text });
  expect(result).toMatchObject({ state: "draft", analysisAgeHoursApprox: 48, completeRequiredFields: true,
    requiresHumanConfirmation: true, socialAvailable: false, report: { status: "clean", holders: 989, topHolder: 3.1, top10: 23.3, network: 3.2, safeLiquidity: true } });
});
it("does not confuse top-10 concentration with flagged supply", () => {
  const result = deepnetsCaptureDraft({ ...base, text: text.replace("Clean", "Risky") });
  expect(result).toMatchObject({ state: "draft", completeRequiredFields: false, draft: { walletSupplyPct: null } });
});
it("rejects incomplete page and wrong mint", () => {
  expect(deepnetsCaptureDraft({ ...base, text: "Loading..." }).state).toBe("report_unavailable");
  expect(deepnetsCaptureDraft({ ...base, text, visibleMintConfirmed: false }).state).toBe("identity_unverified");
});
it("accepts the observed current PSTR clean layout without safety-detail heading", () => {
  const mint = "HPtB7L65mfTwd4UQEKW3Fo5G1ASijF2iAXQEnDFnBTXh";
  const result = deepnetsCaptureDraft({ ...base, mint, url: "https://deepnets.ai/token/" + mint,
    text: "Clean\nAnalysis from\n2h ago\n1,005\nHOLDERS\n4.2%\nTOP HOLDER\nHOLDER GRAPH\n27.7%\nTOP 10\n4.4% / 9\nTOP NETWORK\nSocial Research\nNo social research has been run for this token yet.\nLiquidity\nLiquidity ok: 99% of $17,636 liquidity is locked or burned" });
  expect(result).toMatchObject({ state: "draft", analysisAgeHoursApprox: 2, completeRequiredFields: true, lpLockedOrBurnedPct: 99, liquidityUsd: 17636, socialAvailable: false, report: { status: "clean", holders: 1005, topHolder: 4.2, top10: 27.7, network: 4.4 }});
});
