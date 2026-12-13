import type { DeepnetsReview } from "../ui/deepnets";
import type { N, Token } from "./model";
export type DN = Omit<DeepnetsReview, "note" | "mint">;
export function dnScore(d?: DN | null): N {
  if (!d) return null;
  if (d.status === "dangerous" || d.safeLiquidity === false) return 0;
  if (d.safeLiquidity !== true) return null;
  if (d.status === "clean") return 100;
  const h = d.walletSupplyPct;
  return d.status === "risky" &&
    h != null &&
    Number.isFinite(h) &&
    h >= 0 &&
    h <= 100
    ? Math.round(80 * (1 - h / 100))
    : null;
}
export type FomoSummary = {
  at: number;
  source: "snapshot" | "cache";
  posts: N;
  authors: N;
  capped: boolean;
};
export function coverage(
  t: Token,
  now: number,
  live?: { marketCap?: number; liquidity?: { usd: number } },
) {
  const fresh =
    t.priceAt != null && now >= t.priceAt && now - t.priceAt <= 1800000;
  const checks: [string, boolean][] = [
    ["Lock MC", (t.lock ?? 0) > 0],
    ["Fresh MC", live?.marketCap != null || (fresh && t.latest.mc != null)],
    ["Liquidity", live?.liquidity?.usd != null || t.latest.liq != null],
    ["Holders", t.latest.holders != null],
    ["Mint authority", t.mintOff != null],
    ["Freeze authority", t.freezeOff != null],
    ["Top 10", t.top != null],
    ["Bundlers", t.bundle != null],
    ["Dev supply", t.dev != null],
    ["LP reading", t.lp != null],
    ["Buyer quality", t.quality != null],
    ["FOMO window", t.fomo?.posts != null && !t.fomo.capped],
    ["X mint search", !!t.xAt],
    ["Deepnets", dnScore(t.dn) != null],
  ];
  const gaps = checks.filter(([, ok]) => !ok).map(([name]) => name);
  const issues: string[] = [];
  if (
    t.rankHolders != null &&
    t.latest.holders != null &&
    Math.abs(t.rankHolders - t.latest.holders) >
      0.2 * Math.max(1, t.latest.holders)
  )
    issues.push("Holder counts differ by over 20%");
  if (t.fomo?.capped) issues.push("Partial FOMO window");
  if (t.xAt && now - t.xAt > 3600000) issues.push("X report over 1h old");
  if (t.fomo && now - t.fomo.at > 12 * 3600000)
    issues.push("FOMO over 12h old");
  if (t.lp == null && t.lockLp != null) issues.push("Historical LP only");
  if (t.dn?.safeLiquidity === false) issues.push("Liquidity marked unsafe");
  return {
    gaps,
    issues,
    total: checks.length,
    filled: checks.length - gaps.length,
    percent: Math.round(100 * (1 - gaps.length / checks.length)),
  };
}
