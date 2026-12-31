import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV01TokenDetail } from "@/lib/v01/data";
import { getV01PublicAiCostEstimate } from "@/lib/v01/ai-verdict";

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
    const [data, aiEstimate] = await Promise.all([
      loadV01TokenDetail(db, mint, { readOnly: true, publicPresentation:true }),
      getV01PublicAiCostEstimate(db),
    ]);
    if (!data) {
      return NextResponse.json({ error: "Token not found." }, { status: 404 });
    }
    const t = data.detail.item;
    // Compact live polling payload for fast, low-noise updates on /v01/[mint]
    return NextResponse.json(
      {
        generatedAt: data.generatedAt,
        mint,
        mcap: t.mcap,
        priceAt: t.priceAt,
        marketMetricClockAt:data.detail.marketPriceClockAt??null,marketBasis:data.marketBasis,gainStatus:data.gainStatus,
        selectedBuyers:data.selectedBuyers,selectedBuyerScope:data.selectedBuyerScope,
        nowX: t.nowX,
        peakX: t.peakX,
        liq: data.detail.liq,
        volH1: data.detail.volH1,
        buysH1: data.detail.buysH1,
        sellsH1: data.detail.sellsH1,
        holders: data.detail.holders, holderAt:data.detail.holderAt, primaryPool:data.detail.primaryPool, holderSource:data.detail.holderSource, top10:data.detail.top10, insiderPct:data.detail.insiderPct, primaryLpLockPct:data.detail.primaryLpLockPct, primaryLiqUsd:data.detail.primaryLiqUsd, largestNonPoolPct:data.detail.largestNonPoolPct,
        confidence: t.confidence,
        smartCount: data.smartCount,
        kolCount: data.kolCount,
        intelWalletCount: data.intelWalletCount,
        below5k: data.below5k,
        quality: data.quality,
        milestoneCount: data.allMilestones.length,
        snapshotCount: data.snaps.length,
        verdicts: data.verdicts,
        aiEstimate,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (err) {
    const msg = "Failed to load token";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
