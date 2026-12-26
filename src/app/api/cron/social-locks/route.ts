import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runSelectiveAutoCapture } from "@/lib/v1/research-snapshots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export const preferredRegion = "sin1";

/** Selective automatic capture (FOMO + social + PumpFOMO when enabled + AI verdict), once per mint, only for
 *  first STRONG entries and promoted high-confidence first locks. Replaces the every-lock/relock social run. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  if (process.env.AUTO_SOCIAL_DISABLED === "1") return Response.json({ skipped: "disabled" });
  const url = new URL(request.url);
  const mintParam = url.searchParams.get("mint")?.trim() || null;
  void mintParam;
  return runCronMaybeInBackground(request, (db) => runSelectiveAutoCapture(db));
}
