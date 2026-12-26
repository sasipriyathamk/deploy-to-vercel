import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCaptureStep } from "@/lib/capture/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Multi-source data capture (record-only). Kicked after poll/gains/recheck; safe to call any time. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  const started = Date.now();
  return runCronMaybeInBackground(request, (db) => runCaptureStep(db, started + 100_000));
}
