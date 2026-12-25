import { NextResponse } from "next/server";
import { cronAuthorized, unauthorized } from "@/lib/http";
import { getDb } from "@/lib/db/index";
import { runPipzoPipeline } from "@/lib/v01/pipeline";
import { captureStrongEntries, updateStrongEntryOutcomes } from "@/lib/v1/strong-entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 60;

/** Pipzo V0.1 own pipeline: discover new selected-wallet buys since go-live, poll our prices, evaluate our own locks. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  try {
    const db = await getDb();
    const result = await runPipzoPipeline(db, Date.now() + 45_000);
    // Pipzo V1: save the first STRONG snapshot per token, then refresh outcomes. Never fails the pipeline.
    let strongEntries: unknown;
    try {
      const captured = await captureStrongEntries(db);
      const outcomes = await updateStrongEntryOutcomes(db);
      strongEntries = { ...captured, ...outcomes };
    } catch (err) {
      strongEntries = { error: err instanceof Error ? err.message.slice(0, 200) : "error" };
    }
    return NextResponse.json({ ...result, strongEntries }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message.slice(0, 200) : "error" }, { status: 500 });
  }
}
