import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";
import { kickCapture, kickKeelo, kickLive, kickWalletFollow } from "@/lib/capture/kick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  kickCapture(request);
  kickLive(request);
  kickKeelo(request);
  kickWalletFollow(request);
  return runCronMaybeInBackground(request, (db) => runCron(db, "poll"));
}
