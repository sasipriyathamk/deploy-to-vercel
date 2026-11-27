/** Wallet buys and sells are discovery/recheck triggers only — never a scoring input. */

export const TRADE_RECHECK_DEDUPE_MS = 90_000;

export type TradeFollowup = "enrich_t0" | "recheck_trade" | null;

/**
 * Decide what a tracked-wallet buy or sell should enqueue for a mint.
 * `null` token means the row is about to be inserted as `seen`.
 */
export function tradeFollowup(token: { status: string; lastCheckedAt: Date | null } | null): TradeFollowup {
  if (!token) return "enrich_t0";
  if (token.status === "rejected_junk") return null;
  if (token.status === "seen") return "enrich_t0";
  if (token.status === "watching" || token.status === "candidate" || token.status === "archived") {
    return "recheck_trade";
  }
  return null;
}

export function shouldSkipTradeRecheck(input: {
  hasOpenJob: boolean;
  latestJobCreatedAt: Date | null;
  now: Date;
  windowMs?: number;
}): boolean {
  if (input.hasOpenJob) return true;
  if (!input.latestJobCreatedAt) return false;
  return input.now.getTime() - input.latestJobCreatedAt.getTime() < (input.windowMs ?? TRADE_RECHECK_DEDUPE_MS);
}
