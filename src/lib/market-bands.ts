/**
 * Shared market-cap bands and the site-wide hard cap.
 * Every list, stat, alert and GMGN spend should use these constants.
 */
export const LATE_MCAP_USD = 200_000;
export const CONVICTION_MIN_MCAP_USD = 500_000;
/** Tokens whose known MC is above this are ignored everywhere. */
export const MAX_MCAP_USD = 50_000_000;

export type McapBand = "early" | "late" | "conviction";

export const MCAP_BANDS: { key: McapBand; label: string }[] = [
  { key: "early", label: "Early <$200k" },
  { key: "late", label: "Late $200k–$500k" },
  { key: "conviction", label: "Conviction $500k–$50M" },
];

/** First positive finite value, typically current MC then lock/entry MC. */
export function knownMcap(...values: Array<number | null | undefined>): number | null {
  for (const value of values) {
    if (value != null && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

export function exceedsMaxMcap(...values: Array<number | null | undefined>): boolean {
  const mcap = knownMcap(...values);
  return mcap != null && mcap > MAX_MCAP_USD;
}

export function mcapBand(mcap: number | null | undefined): McapBand | null {
  if (mcap == null || !Number.isFinite(mcap) || mcap <= 0 || mcap > MAX_MCAP_USD) return null;
  if (mcap >= CONVICTION_MIN_MCAP_USD) return "conviction";
  if (mcap >= LATE_MCAP_USD) return "late";
  return "early";
}

export function mcapFlags(mcap: number | null | undefined): { late: boolean; conviction: boolean; band: McapBand | null } {
  const band = mcapBand(mcap);
  return { late: band === "late", conviction: band === "conviction", band };
}
