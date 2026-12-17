/**
 * Bound waiting for the drain phase, independently of wallet polling's budget.
 * This is not cancellation: callers must also give work cooperative deadlines.
 * Work already in flight can finish after Promise.race returns; avoid treating
 * timedOut as a successful drain or evidence of an empty queue.
 */
export const CRON_HARD_DEADLINE_MS = 100_000;
const RECHECK_QUEUE_BUDGET_MS = 70_000;
export const RECHECK_WORK_BUDGET_MS = 85_000;

/** Shared-start budget: preceding price refresh and polling consume this window too. */
export function recheckQueueBudgetMs(startedAt: number, now = Date.now()): number {
  return Math.max(0, RECHECK_QUEUE_BUDGET_MS - Math.max(0, now - startedAt));
}

export type DeadlineResult<T> =
  | { timedOut: true }
  | { timedOut: false; value: T };

export async function withCronDeadline<T>(
  work: () => Promise<T>,
  ms = CRON_HARD_DEADLINE_MS,
): Promise<DeadlineResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  try {
    return await Promise.race([
      work().then((value) => ({ timedOut: false as const, value })),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
