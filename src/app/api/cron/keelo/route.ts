import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runKeelo } from "@/lib/keelo/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Keelo paper trader. Kicked after every pipeline cron; its own lease keeps it to one run per ~4.5 min. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runKeelo(db));
}
