/**
 * Cron routes set maxDuration = 120s (Pro). Work that overruns is killed
 * mid-flight, so `finally` never runs: pipeline_lock stays held until the
 * steal window and pipeline_runs is left unfinished. Cap work at 100s so
 * the lease is always released and the finish timestamp is always written.
 */
export const CRON_HARD_DEADLINE_MS = 100_000;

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
