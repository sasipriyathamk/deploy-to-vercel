import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, (db) => runCron(db, "archive"));
}
