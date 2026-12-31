import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { sweepProAlerts } from "@/lib/pro-alerts/sweep";

export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 45;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, sweepProAlerts);
}
