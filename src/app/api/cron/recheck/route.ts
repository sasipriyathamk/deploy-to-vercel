import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";
import { kickCapture, kickKeelo, kickLive } from "@/lib/capture/kick";
import { kickSources } from "@/lib/sources/kick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  kickCapture(request);
  kickLive(request);
  kickKeelo(request);
  kickSources(request);
  return runCronMaybeInBackground(request, (db) => runCron(db, "recheck"));
}
