import { after } from "next/server";
import { cronAuthHeaders, cronOrigin } from "@/lib/http";

/** Fire /api/cron/socials after a pipeline cron (fire-and-forget; its own lease limits it to one run per ~6 min). */
export function kickSocials(request: Request): void {
  if (process.env.SOCIALS_DISABLED === "1") return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/socials?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next cron run kicks again.
    }
  });
}
