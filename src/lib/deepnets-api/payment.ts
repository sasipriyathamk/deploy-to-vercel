import { isSolanaAddress } from "@/lib/logic/address";
import { isDeepnetsEndpoint, type DeepnetsEndpoint } from "./types";

export const DEEPNETS_ORIGIN = "https://api.deepnets.ai";
export const DEEPNETS_TREASURY = "Bn7sLNmcL9ru5kt9gNwVn8e8Sx912dBTxiUBNiwjbiY8";
export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
// USDC has six decimals; $0.01 is exactly 10,000 base units.
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export function deepnetsUrl(mint: string, endpoint: DeepnetsEndpoint): string {
  if (!isSolanaAddress(mint) || !isDeepnetsEndpoint(endpoint)) throw new Error("Invalid Deepnets request");
  return `${DEEPNETS_ORIGIN}/api/${endpoint}?mint=${encodeURIComponent(mint)}`;
}

export function isAllowedQuote(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const q = value as Record<string, unknown>;
  const extra = q.extra as Record<string, unknown> | undefined;
  if (extra?.splits != null && (!Array.isArray(extra.splits) || extra.splits.length !== 0)) return false;
  return q.scheme === "exact" && q.network === SOLANA_MAINNET &&
    q.asset === USDC_MINT && q.payTo === DEEPNETS_TREASURY && q.amount === "10000";
}
