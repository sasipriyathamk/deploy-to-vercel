import { cronAuthorized, logCronRejection, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";
import { kickCapture, kickKeelo, kickLive, kickWalletFollow, kickResearch } from "@/lib/capture/kick";
import { kickSources } from "@/lib/sources/kick";
import { kickSocials } from "@/lib/socials/kick";
import { kickSocialLocks } from "@/lib/social-research/auto";
import { kickTokenAi } from "@/lib/ai/token-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;
export const preferredRegion = "sin1";

export async function GET(request: Request) {
  if (!cronAuthorized(request)) { logCronRejection(request, "poll"); return unauthorized(); }
  kickCapture(request);
  kickResearch(request);
  kickLive(request);
  kickKeelo(request);
  kickSources(request);
  kickSocials(request);
  kickSocialLocks(request);
  kickTokenAi(request);
  kickWalletFollow(request);
  return runCronMaybeInBackground(request, (db) => runCron(db, "poll"));
}
