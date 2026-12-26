import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { writeDenied } from "@/lib/write-auth";
import { loadV01Verdicts } from "@/lib/v01/data";
import { generateV01AiVerdict, getV01AiCostEstimate } from "@/lib/v01/ai-verdict";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(_request: Request, ctx: { params: Promise<{ mint: string }> }) {
  try {
    const { mint } = await ctx.params;
    if (!isSolanaAddress(mint)) {
      return NextResponse.json({ error: "Invalid Solana mint address." }, { status: 400 });
    }
    const db = await getDb();
    const [verdicts, estimate] = await Promise.all([
      loadV01Verdicts(db, mint, 10),
      getV01AiCostEstimate(db),
    ]);
    return NextResponse.json({ verdicts, estimate }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load verdicts";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ mint: string }> }) {
  const denied = writeDenied(request);
  if (denied) return denied;
  try {
    const { mint } = await ctx.params;
    if (!isSolanaAddress(mint)) {
      return NextResponse.json({ error: "Invalid Solana mint address." }, { status: 400 });
    }
    const body = (await request.json().catch(() => ({}))) as { trigger?: "initial" | "refresh" };
    const trigger = body.trigger === "initial" ? "initial" : "refresh";
    const db = await getDb();
    const res = await generateV01AiVerdict(db, mint, trigger);
    if (!res.ok) {
      return NextResponse.json(
        { error: res.error, estimate: res.estimate },
        { status: res.status },
      );
    }
    const verdicts = await loadV01Verdicts(db, mint, 10);
    return NextResponse.json({ verdict: res.verdict, verdicts });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to generate verdict";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
