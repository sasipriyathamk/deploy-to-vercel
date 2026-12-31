import { NextResponse } from "next/server";
import { admitManualProvider } from "@/lib/manual-provider-admission";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { captureResearchSnapshot } from "@/lib/v1/research-snapshots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 90;

/** Manual "Refresh latest": fresh FOMO, social, PumpFOMO (when enabled) and AI verdict, saved as a new dated snapshot. */
export async function POST(request: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ error: "Invalid Solana mint address" }, { status: 400 });
  try {
    const admission = await admitManualProvider(request, getDb);
    if ("denied" in admission) return admission.denied;
    const { db } = admission;
    const result = await captureResearchSnapshot(db, mint, "manual");
    const messages: string[] = [];
    if (result.social === "cap_reached" || result.social === "cap_reached_used_stored")
      messages.push("Social research daily cap reached (100/day Monid). Saved the last stored social report instead.");
    if (result.social === "cooldown" || result.social === "cooldown_used_stored")
      messages.push("Social research is cooling down for this token (10 min). Saved the last stored social report instead.");
    if (result.ai === "cap_reached") messages.push(result.aiNote ?? "Daily AI verdict cap reached (40/day).");
    if (result.pump === "disabled") messages.push("PumpFOMO is off until a working key is added.");
    return NextResponse.json({ ...result, messages }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message.slice(0, 200) : "refresh error" }, { status: 500 });
  }
}
