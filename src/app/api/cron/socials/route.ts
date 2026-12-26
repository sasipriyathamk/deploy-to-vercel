import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runSocials } from "@/lib/socials/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Dex paid / CTO / socials refresh. Kicked after every pipeline cron; lease keeps it to one run per ~6 min. Display only. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runSocials(db));
}
