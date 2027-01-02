/** Caps so a large tracked-wallet list cannot flood Helius or the parse_rpc queue. */

export const SIGS_PER_WALLET = 25;
/** Larger pages cost the same signature RPC; keep one page per wallet per run. */
export const SIGS_PER_WALLET_CURSOR = 100;
export type PollTier = "primary" | "secondary" | "reserve";
export const SECONDARY_POLL_MINUTES = 15;
export function signaturePageSize(cursor: string | null, tier?: PollTier): number {
  return cursor ? tier === "primary" ? 500 : tier === "secondary" ? 250 : SIGS_PER_WALLET_CURSOR : SIGS_PER_WALLET;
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

/** Pin a full page's head while walking backwards toward the last committed cursor.
 * A crash/retry replays stored signatures safely. A brand new wallet bootstraps only its first page.
 */
export function planWalletPoll(input: {
  previousCursor: string | null;
  pendingHead?: string | null;
  newest: string | null;
  oldest?: string | null;
  fetched: number;
  cap?: number;
  exhausted: boolean;
}): { lastSignature: string | null; resumeBefore: string | null; resumeHead: string | null; throttled: boolean } {
  const cap = input.cap ?? SIGS_PER_WALLET;
  const head = input.pendingHead ?? input.newest ?? input.previousCursor;
  const full = !input.exhausted && input.fetched >= cap && Boolean(input.newest);
  if (full && input.previousCursor && input.oldest && head) {
    return { lastSignature: input.previousCursor, resumeBefore: input.oldest, resumeHead: head, throttled: true };
  }
  return { lastSignature: head, resumeBefore: null, resumeHead: null, throttled: full };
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
