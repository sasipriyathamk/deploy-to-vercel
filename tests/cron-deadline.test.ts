import { describe, expect, it } from "vitest";
import { CRON_HARD_DEADLINE_MS, withCronDeadline } from "@/lib/logic/cron-deadline";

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
