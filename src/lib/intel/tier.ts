/** Keel Intel tiers by how many distinct tracked wallets bought. Pure, shared by the alert, the cards and the table. */
export type IntelTier = 2 | 3 | 4;
export const INTEL_TIERS: readonly IntelTier[] = [2, 3, 4];
export const TIER_LABEL: Record<IntelTier, string> = { 2: "Good", 3: "Very Good", 4: "Strong candidate" };
export const TIER_RULE: Record<IntelTier, string> = { 2: "2+ wallets", 3: "3+ wallets", 4: "4+ wallets" };

/** Highest tier reached by a wallet count, or 0 when below 2 wallets. */
export function tierOf(wallets: number | null | undefined): 0 | IntelTier {
  const n = wallets == null || !Number.isFinite(wallets) ? 0 : Math.floor(wallets);
  return n >= 4 ? 4 : n >= 3 ? 3 : n >= 2 ? 2 : 0;
}

export function tierLabel(wallets: number | null | undefined): string | null {
  const t = tierOf(wallets);
  return t === 0 ? null : TIER_LABEL[t];
}

/** Entry source shown on cards and the table. */
export type IntelSource = "multi" | "lock";
export const SOURCE_LABEL: Record<IntelSource, string> = { multi: "Multi", lock: "Lock" };
