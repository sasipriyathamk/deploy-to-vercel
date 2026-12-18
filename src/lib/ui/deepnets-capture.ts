import { createHash } from "node:crypto";
import { isSolanaAddress } from "../logic/address";
import { parseReport } from "./deepnets-report";

type PageEvidence = { mint: string; url: string; visibleMintConfirmed: boolean; text: string; capturedAt: string };
const origin = "https://deepnets.ai";

/** Convert one authenticated-by-identity, publicly rendered page into a review draft.
 * Captures never spend credits, imply a fresh analysis, or write to the review table.
 */
export function deepnetsCaptureDraft(e: PageEvidence) {
  if (!isSolanaAddress(e.mint) || e.url !== origin + "/token/" + e.mint || !e.visibleMintConfirmed) {
    return { state: "identity_unverified" as const };
  }
  const report = parseReport(e.text);
  if (!report || !( /^Safety details\s*$/im.test(e.text) || (/^Liquidity\s*$/im.test(e.text) && report.holders !== null && report.topHolder !== null))) return { state: "report_unavailable" as const };
  const age = (e.text.match(/(?:Analysis from|Analyzed)\s+(\d+)\s*([mhdw])\s+ago/i));
  const ageHours = age ? Number(age[1]) * ({ m: 1 / 60, h: 1, d: 24, w: 168 }[age[2].toLowerCase()] ?? 0) : null;
  const warnings: string[] = [];
  if (ageHours === null || ageHours > 6) warnings.push("Analysis age unavailable or older than six hours");
  if (report.safeLiquidity === null) warnings.push("Liquidity assessment unavailable");
  if (report.status !== "clean" && report.tagged === null) warnings.push("Explicit flagged-wallet supply unavailable");
  const socialAvailable = !/No social research has been run/i.test(e.text) && report.potential !== null;
  if (!socialAvailable) warnings.push("Social research unavailable");
  const lpMatch = e.text.match(/Liquidity ok:\s*([\d.]+)% of \$([\d,]+(?:\.\d+)?) liquidity is locked or burned/i);
  const lpLockedOrBurnedPct = lpMatch ? Number(lpMatch[1]) : null;
  const liquidityUsd = lpMatch ? Number(lpMatch[2].replaceAll(",", "")) : null;
  const walletSupplyPct = report.status === "clean" ? null : report.tagged;
  const draft = {
    mint: e.mint, status: report.status, safeLiquidity: report.safeLiquidity, walletSupplyPct,
    note: [
      "Deepnets public cached report",
      "Source: " + e.url,
      "Captured: " + e.capturedAt,
      "Analysis age: " + (ageHours === null ? "unverified" : ageHours + "h, page-reported"),
      "Holders: " + (report.holders ?? "unavailable"),
      "Top holder: " + (report.topHolder == null ? "unavailable" : report.topHolder + "%"),
      "Top 10: " + (report.top10 == null ? "unavailable" : report.top10 + "%"),
      "Top network: " + (report.network == null ? "unavailable" : report.network + "%"),
      "Flagged supply: " + (walletSupplyPct == null ? "unavailable/not applicable" : walletSupplyPct + "%"),
      "LP locked or burned: " + (lpLockedOrBurnedPct === null ? "unavailable" : lpLockedOrBurnedPct + "% of $" + liquidityUsd),
      "Social: " + (socialAvailable ? "reported" : "unavailable"),
    ].join("\n"),
  };
  return {
    state: "draft" as const, source: e.url, capturedAt: e.capturedAt,
    analysisAgeHoursApprox: ageHours, evidenceHash: createHash("sha256").update(e.text).digest("hex"),
    report: { status: report.status, holders: report.holders, topHolder: report.topHolder, top10: report.top10,
      network: report.network, tagged: report.tagged, cluster: report.cluster, risks: report.risks,
      safeLiquidity: report.safeLiquidity, potential: report.potential, mentions: report.mentions },
    lpLockedOrBurnedPct, liquidityUsd, socialAvailable, warnings, requiresHumanConfirmation: true, draft,
    completeRequiredFields: report.safeLiquidity !== null && (report.status === "clean" || (walletSupplyPct !== null && walletSupplyPct >= 0 && walletSupplyPct <= 100)),
  };
}
