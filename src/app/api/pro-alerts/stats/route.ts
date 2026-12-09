import { withDb } from "@/lib/http";
import { loadProStats, parseProStatsQuery } from "@/lib/pro-alerts/stats";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withDb((db) => loadProStats(db, parseProStatsQuery(new URL(request.url).searchParams)));
}
