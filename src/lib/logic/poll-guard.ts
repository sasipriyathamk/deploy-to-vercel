/** Caps so a large tracked-wallet list cannot flood Helius or the parse_rpc queue. */

export const SIGS_PER_WALLET = 25;
/**
 * Page size once a wallet has a cursor. getSignaturesForAddress costs the same at 25 or 100,
 * and with `until` it only returns sigs newer than the cursor, so a busy wallet's burst
 * (>25 txs between polls) is no longer fast-forwarded past. First poll (no cursor) stays at 25.
 */
export const SIGS_PER_WALLET_CURSOR = 100;

export function signaturePageSize(cursor: string | null): number {
  return cursor ? SIGS_PER_WALLET_CURSOR : SIGS_PER_WALLET;
}
export const PARSE_RPC_CEILING = 300;
export const STALE_PARSE_RPC_MINUTES = 30;
export const POLL_WALLET_BUDGET_MS = 120_000;
/** Enough for 100 enabled wallets in one tick; leftovers rotate by last_polled_at. */
export const WALLET_POLL_LIMIT = 500;
/** Parallel getSignaturesForAddress calls. One credit each; no extra calls per wallet. */
export const WALLET_POLL_CONCURRENCY = 10;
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

/** Run `fn` over items with at most `concurrency` in flight. */
export async function poolMap<T, R>(items: readonly T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  if (!items.length) return results;
  const width = Math.max(1, Math.min(concurrency, items.length));
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: width }, () => worker()));
  return results;
}
