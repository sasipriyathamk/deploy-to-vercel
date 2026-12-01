import { after } from "next/server";
import { cronAuthHeaders, cronOrigin } from "@/lib/http";
import { sourcesIngestEnabled } from "@/lib/sources/enabled";

/** Fire /api/cron/sources after a pipeline cron (fire-and-forget; its own lease limits it to one run per ~10 min). */
export function kickSources(request: Request): void {
  if (!sourcesIngestEnabled()) return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/sources?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}
