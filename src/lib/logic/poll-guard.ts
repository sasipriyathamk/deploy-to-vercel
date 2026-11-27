/** Caps so 20–30 tracked wallets cannot flood Helius or the parse_rpc queue. */

export const SIGS_PER_WALLET = 25;
export const PARSE_RPC_CEILING = 150;
export const STALE_PARSE_RPC_MINUTES = 30;
export const POLL_WALLET_BUDGET_MS = 20_000;
export const WALLET_POLL_LIMIT = 30;
export const WALLET_START_HEADROOM_MS = 2_000;
/** UI badge: a wallet printing this many events in an hour is treated as noisy. */
export const NOISY_EVENTS_1H = 40;

export function shouldStartWallet(nowMs: number, deadlineMs: number, headroomMs = WALLET_START_HEADROOM_MS): boolean {
  return nowMs + headroomMs < deadlineMs;
}

export function parseRpcRoom(pending: number, ceiling = PARSE_RPC_CEILING): number {
  return Math.max(0, Math.floor(ceiling - Math.max(0, pending)));
}

/**
 * One page, newest first, capped at SIGS_PER_WALLET.
 * If the wallet still has older unread signatures, fast-forward last_signature
 * to the newest tip after sampling those recent sigs — never resume a historical backfill.
 */
export function planWalletPoll(input: {
  previousCursor: string | null;
  newest: string | null;
  fetched: number;
  cap?: number;
  exhausted: boolean;
}): { lastSignature: string | null; resumeBefore: null; throttled: boolean } {
  const cap = input.cap ?? SIGS_PER_WALLET;
  const tip = input.newest ?? input.previousCursor;
  const throttled = !input.exhausted && input.fetched >= cap && Boolean(input.newest);
  return { lastSignature: tip, resumeBefore: null, throttled };
}
