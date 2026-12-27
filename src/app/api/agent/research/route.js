import { delayedCoverage } from "../../../../lib/research/delayed.mjs";
import { recentMemory } from "../../../../lib/research/memory.mjs";
import { unstable_cache } from "next/cache";
import { db } from "../../../../lib/store.mjs";
import { researchStatus } from "../../../../lib/research/runtime.mjs";
import { evaluateResearch } from "../../../../lib/research/evaluation.mjs";

export const dynamic = "force-dynamic";
const summary = unstable_cache(
  async () => ({
    evaluatedAt: new Date().toISOString(),
    delayed: await delayedCoverage(db(AbortSignal.timeout(3000))),
    portfolios: await evaluateResearch(db(AbortSignal.timeout(5000))),
  }),
  ["research-summary-v2"],
  { revalidate: 300 },
);

export async function GET() {
  const enabled = process.env.KEEL_RESEARCH_ENABLED === "1";
  if (!enabled) return Response.json({ status: "Disabled", portfolios: null });
  try {
    const state = await researchStatus(db(AbortSignal.timeout(2000)), true);
    if (state.status === "Unavailable") throw Error("Research unavailable");
    const memory = process.env.KEEL_RESEARCH_MEMORY === "1"
      ? await recentMemory(db(AbortSignal.timeout(1500))).catch(() => null)
      : undefined;
    return Response.json(
      { ...state, memory, ...(await summary()) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return Response.json({ status: "Unavailable", portfolios: null }, { status: 503 });
  }
}
