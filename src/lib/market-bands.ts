/**
 * Shared market-cap bands and the site-wide hard cap.
 * Every list, stat, alert and GMGN spend should use these constants.
 */
export const LATE_MCAP_USD = 200_000;
export const CONVICTION_MIN_MCAP_USD = 500_000;
/** Tokens whose known MC is above this are ignored everywhere. */
export const MAX_MCAP_USD = 50_000_000;
/** Live entry ceiling; continue observing above this for outcomes. */
export const ENTRY_MAX_MCAP_USD = 15_000_000;
/**
 * Conf80 minimum entry market cap. NOT a veto: a token that passes every other Conf80 check
 * below this goes to "ready, waiting for $11K" (conf80_ready), is price-refreshed every tick,
 * and locks the first tick its fresh MC is >= this while the other checks still pass.
 */
export const CONF80_MIN_MCAP_USD = 11_000;
/** A market cap older than this is treated as unknown for the Conf80 minimum (token waits, never locks on it). */
export const CONF80_MCAP_FRESH_MIN = 5;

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
