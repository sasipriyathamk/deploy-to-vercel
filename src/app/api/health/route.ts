import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/db/index";
import { ingestBanner, pipelineStats, watchingFreshness } from "@/lib/db/repo";
import { presentStats } from "@/lib/present";
import { loadSocialHealth } from "@/lib/social-research/auto";
import { loadAiCostSummary } from "@/lib/ai/usage-log";
import { priceDriftCheck } from "@/lib/price-drift";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET() {
  try {
    const handle = await getDatabase();
    const [rawStats, freshness, ingest, socialHealth, aiCost, priceDrift] = await Promise.all([
      pipelineStats(handle.db),
      watchingFreshness(handle.db),
      ingestBanner(handle.db),
      loadSocialHealth(handle.db).catch(() => null),
      loadAiCostSummary(handle.db).catch(() => null),
      priceDriftCheck(handle.db).catch(() => null),
    ]);
    const stats = presentStats(rawStats);
    return NextResponse.json({
      ok: true,
      database: handle.mode,
      watchingFreshness: freshness,
      queue: stats.queue,
      depthByType: stats.depthByType,
      runs: stats.runs,
      dataQuality: stats.dataQuality,
      ingest,
      socialHealth,
      aiCost,
      priceDrift,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unavailable";
    return NextResponse.json({ ok: false, error: message }, { status: 503 });
  }
}
