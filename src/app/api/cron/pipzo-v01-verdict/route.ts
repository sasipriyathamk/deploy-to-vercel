import { NextResponse } from "next/server";
import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db/index";
import { runAutoVerdicts } from "@/lib/v01/auto-verdict";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 120;

/** Pipzo V0.1 auto verdicts: only tokens that moved >= 30% since their last verdict / lock. ?dry=1 lists candidates without calling AI. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  const dryRun = new URL(request.url).searchParams.get("dry") === "1";
  try {
    const db = await getDb();
    const result = await runAutoVerdicts(db, { dryRun, deadlineMs: Date.now() + 90_000 });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message.slice(0, 200) : "error" }, { status: 500 });
  }
}
