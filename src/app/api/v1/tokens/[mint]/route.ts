import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV1TokenDetail } from "@/lib/v1/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(_request: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!isSolanaAddress(mint)) {
    return NextResponse.json({ error: "Invalid Solana mint address" }, { status: 400 });
  }
  // Even refresh=1 is a stored read; provider work is not permitted by public GET.
  try {
    const db = await getDb();
    const data = await loadV1TokenDetail(db, mint, { readOnly: true, publicPresentation:true });
    if (!data) return NextResponse.json({ error: "Token not found" }, { status: 404 });
    return NextResponse.json({...data,v01:{...data.v01,forecast:null,v01Signals:null,forecastStatus:"withheld_unverified_anchor"}}, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message.slice(0, 200) : "detail error" },
      { status: 500 },
    );
  }
}
