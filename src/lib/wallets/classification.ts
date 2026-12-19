import type { WalletSummary } from "./review";

export const WALLET_TIERS = ["S", "A", "B", "C"] as const;
export type WalletTier = typeof WALLET_TIERS[number];
export const TIER_INFO = {
  S: { label: "Priority evidence", explanation: "20+ scored tokens; ≥35% recorded 2×, ≥25% first-in, ≤20% weak market." },
  A: { label: "Useful evidence", explanation: "10+ scored tokens; ≥25% recorded 2× or ≥25% first-in, ≤35% weak market." },
  B: { label: "Watch / limited evidence", explanation: "Enabled with tokens in scope but does not meet S/A criteria; not a removal recommendation." },
  C: { label: "Off / no tokens in scope", explanation: "Disabled, or enabled with no retained tokens in the selected window and scope. Not proof of wallet inactivity." },
} satisfies Record<WalletTier, {label: string; explanation: string}>;

/** Display-only cohort label; never used by polling, discovery or scoring. */
export function classifyWallet(w: Pick<WalletSummary, "enabled" | "tokens" | "scored" | "hit2x" | "first" | "rugged">): WalletTier {
  if (!w.enabled || w.tokens === 0) return "C";
  if (!w.scored) return "B";
  const hits = w.hit2x / w.scored, first = w.first / w.tokens, rug = w.rugged / w.scored;
  if (w.scored >= 20 && hits >= 0.35 && first >= 0.25 && rug <= 0.2) return "S";
  if (w.scored >= 10 && (hits >= 0.25 || first >= 0.25) && rug <= 0.35) return "A";
  return "B";
}
