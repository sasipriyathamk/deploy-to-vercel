import { cronAuthorized, unauthorized, withDb, HttpError } from "@/lib/http";
import { runStageTick } from "@/lib/stages/receipts";
import { runStageWork } from "@/lib/stages/work";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const preferredRegion="sin1";
export const maxDuration=240;
// OFF by default. Never dual-run with the legacy core schedules; final schedule handoff
// is a separate integration gate after Phase 1–3 acceptance and parity review.
export async function GET(req:Request) {
  if (!cronAuthorized(req)) return unauthorized();
  if (process.env.VERCEL_ENV!=="production" || (process.env.KEEL_PHASE4_PIPELINE!=="1" || process.env.KEEL_PHASE4_LEGACY_DRAINED!=="1")) return Response.json({skipped:"disabled"}, {status:409});
  return withDb(async db=>{
    const outcome=await runStageTick(db,stage=>runStageWork(db,stage));
    if ("error" in outcome || ("settled" in outcome && !outcome.settled)) throw new HttpError(503,"Pipeline stage not completed",outcome);
    return outcome;
  });
}
