import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";
import { kickCapture, kickKeelo, kickLive, kickWalletFollow, kickResearch } from "@/lib/capture/kick";
import { kickSources } from "@/lib/sources/kick";
import { kickSocials } from "@/lib/socials/kick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  kickCapture(request);
  kickResearch(request);
  kickLive(request);
  kickKeelo(request);
  kickSources(request);
  kickSocials(request);
  kickWalletFollow(request);
  return runCronMaybeInBackground(request, (db) => runCron(db, "poll"));
}
