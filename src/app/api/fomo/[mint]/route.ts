import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { loadFomoPanel } from "@/lib/fomo/panel";
import { isSolanaAddress } from "@/lib/logic/address";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** FOMO panel for the token page. Display only. Cached ~10 min; fetches FOMO only for locked / Intel tokens; never throws to the page. */
export async function GET(request: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const { mint } = await ctx.params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ error: "Invalid mint." }, { status: 400 });
  try {
    const panel = await loadFomoPanel(await getDb(), mint);
    return NextResponse.json(panel, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("[keel] fomo route", error instanceof Error ? error.message.slice(0, 160) : error);
    return NextResponse.json({ status: "unavailable", error: "FOMO unavailable." }, { status: 200, headers: { "cache-control": "no-store" } });
  }
}
