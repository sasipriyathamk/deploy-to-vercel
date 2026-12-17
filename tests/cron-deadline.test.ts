import { describe, expect, it } from "vitest";
import { CRON_HARD_DEADLINE_MS, RECHECK_WORK_BUDGET_MS, recheckQueueBudgetMs, withCronDeadline } from "@/lib/logic/cron-deadline";

describe("cron hard deadline", () => {
  it("is inside the 120s Vercel maxDuration with room for finally", () => {
    expect(CRON_HARD_DEADLINE_MS).toBe(100_000);
    expect(CRON_HARD_DEADLINE_MS).toBeLessThan(120_000);
  });

  it("returns the work result when it finishes in time", async () => {
    const result = await withCronDeadline(async () => "ok", 50);
    expect(result).toEqual({ timedOut: false, value: "ok" });
  });

  it("resolves timedOut so callers can release the lease instead of hanging", async () => {
    const started = Date.now();
    const result = await withCronDeadline(
      () => new Promise<string>(() => { /* never settles */ }),
      40,
    );
    expect(result).toEqual({ timedOut: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(Date.now() - started).toBeLessThan(200);
  });
});


describe("recheck phase budgets", () => {
  it("deducts preceding work from the queue window", () => {
    expect(recheckQueueBudgetMs(1_000, 1_000)).toBe(70_000);
    expect(recheckQueueBudgetMs(1_000, 21_000)).toBe(50_000);
    expect(recheckQueueBudgetMs(1_000, 71_000)).toBe(0);
    expect(recheckQueueBudgetMs(1_000, 101_000)).toBe(0);
    expect(recheckQueueBudgetMs(1_000, 0)).toBe(70_000);
  });
  it("reserves 15 seconds before the outer drain deadline", () => {
    expect(RECHECK_WORK_BUDGET_MS).toBe(85_000);
    expect(CRON_HARD_DEADLINE_MS - RECHECK_WORK_BUDGET_MS).toBe(15_000);
  });
});
