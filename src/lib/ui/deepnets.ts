/** Shared Deepnets review types and labels. Safe on server and client. */

export const DN_STATUSES = ["clean", "risky", "dangerous"] as const;
export type DnStatus = (typeof DN_STATUSES)[number];
export const DN_FILTERS = ["any", "unreviewed", "clean", "risky", "dangerous"] as const;
export type DnFilter = (typeof DN_FILTERS)[number];

export type DeepnetsReview = {
  mint: string;
  status: DnStatus;
  walletSupplyPct: number | null;
  safeLiquidity: boolean | null;
  note: string | null;
  savedAt?: number;
};

export const isDnStatus = (v: unknown): v is DnStatus =>
  v === "clean" || v === "risky" || v === "dangerous";

export const dnFilterOf = (v: unknown): DnFilter =>
  v === "unreviewed" || v === "clean" || v === "risky" || v === "dangerous" ? v : "any";

export const DN_FILTER_LABEL: Record<DnFilter, string> = {
  any: "Any",
  unreviewed: "Unreviewed",
  clean: "Clean",
  risky: "Risky",
  dangerous: "Dangerous",
};

export function dnBadgeLabel(r: DeepnetsReview): string {
  if (r.status === "clean") return "Clean";
  if (r.status === "dangerous") {
    return r.walletSupplyPct != null ? `Dangerous ${trimPct(r.walletSupplyPct)}%` : "Dangerous";
  }
  return r.walletSupplyPct != null ? `Risky ${trimPct(r.walletSupplyPct)}%` : "Risky";
}

function trimPct(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
}

export function filterByDeepnets<T extends { mint: string }>(
  items: T[],
  reviews: Record<string, DeepnetsReview>,
  filter: DnFilter,
): T[] {
  if (filter === "any") return items;
  if (filter === "unreviewed") return items.filter((t) => !reviews[t.mint]);
  return items.filter((t) => reviews[t.mint]?.status === filter);
}
