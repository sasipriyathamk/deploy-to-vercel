import { after } from "next/server";

/**
 * Fire the capture worker as its own function invocation after a pipeline cron, so capture
 * never eats the pipeline's 60s budget. Fire-and-forget; capture has its own lease.
 */
export function kickCapture(request: Request): void {
  if (process.env.CAPTURE_DISABLED === "1") return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = new URL(request.url).origin;
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/capture?background=1`, {
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}
