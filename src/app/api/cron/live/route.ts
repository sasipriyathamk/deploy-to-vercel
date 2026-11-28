import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runLiveStep } from "@/lib/live/step";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Live prices + OHLCV peaks only (no queue, no Helius). The other cron routes already run this step every tick;
 * point a scheduler here (e.g. every 2 minutes) for a denser cadence.
 */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runLiveStep(db, { maxOhlcv: 10, deadline: Date.now() + 40_000 }));
}
