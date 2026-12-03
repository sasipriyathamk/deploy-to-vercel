import { collectDeepnetsResearch } from "@/lib/deepnets-research";
import { cronAuthorized, unauthorized, withDb } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 60;

export function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return withDb(async db => {
    const report = await collectDeepnetsResearch(db);
    return { mint: report?.mint ?? null, state: report?.state ?? "idle" };
  });
}
