import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { loadIntelDetail } from "@/lib/intel/load";
import { isSolanaAddress } from "@/lib/logic/address";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

/** One token's detail sheet: frozen snapshot, timeline, wallets with first buy + tx. Fetched on tap only. */
export async function GET(request: Request, ctx: { params: Promise<{ mint: string }> }) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const { mint } = await ctx.params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ error: "Invalid mint." }, { status: 400 });
  try {
    const detail = await loadIntelDetail(await getDb(), mint);
    if (!detail) return NextResponse.json({ error: "Not in Keel Intel." }, { status: 404 });
    return NextResponse.json(detail, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("[keel] intel detail", error instanceof Error ? error.message.slice(0, 160) : error);
    return NextResponse.json({ error: "Keel Intel failed." }, { status: 500 });
  }
}
