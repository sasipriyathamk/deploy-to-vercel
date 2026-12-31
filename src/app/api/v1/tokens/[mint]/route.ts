import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV1PublicDetail } from "@/lib/v1/public-observations";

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
    const data = await loadV1PublicDetail(db, mint);
    if (!data) return NextResponse.json({ error: "Token not found" }, { status: 404 });
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: "Detail unavailable" },
      { status: 500 },
    );
  }
}
