import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runSources } from "@/lib/sources/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** CRY-59 extra token sources. Kicked after every pipeline cron; its lease keeps it to one run per ~10 min. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runSources(db));
}
