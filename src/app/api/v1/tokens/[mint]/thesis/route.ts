import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { generateV1ThesisVerdict } from "@/lib/v1/thesis-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 60;

export async function POST(request: Request, ctx: { params: Promise<{ mint: string }> }) {
  const { mint } = await ctx.params;
  if (!isSolanaAddress(mint)) {
    return NextResponse.json({ error: "Invalid Solana mint address" }, { status: 400 });
  }
  const body = (await request.json().catch(() => ({}))) as { trigger?: string };
  const trigger = body.trigger === "latest" ? "latest" : "manual";
  try {
    const db = await getDb();
    const res = await generateV1ThesisVerdict(db, mint, trigger);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message.slice(0, 200) : "thesis error" },
      { status: 500 },
    );
  }
}
