import { NextResponse } from "next/server";
import { getDbUsage, USAGE_CACHE_MS } from "@/lib/db/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const usage = await getDbUsage();
  const shortCache = Boolean(usage.dbError) || usage.computeHint === "unavailable";
  const maxAge = Math.round((shortCache ? 30_000 : USAGE_CACHE_MS) / 1000);
  return NextResponse.json(usage, {
    headers: {
      "Cache-Control": `public, max-age=${maxAge}, s-maxage=${maxAge}`,
    },
  });
}
