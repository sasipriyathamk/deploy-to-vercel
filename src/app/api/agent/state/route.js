import { db } from "../../../../lib/store.mjs";
import { scanStateSql, scanState } from "../../../../lib/scan-state.mjs";
import { researchStatus } from "../../../../lib/research/runtime.mjs";
import { initial } from "../../../../lib/rules.mjs";

export const dynamic = "force-dynamic";

// Live snapshot for /agent polling. Same scan-state query as the page render,
// uncached, so open-position marks and portfolio totals stay current.
export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  if (!process.env.DATABASE_URL) return Response.json({ state: initial(), message: "Offline · database not connected" }, { headers });
  try {
    const rows = await db(AbortSignal.timeout(3500))(scanStateSql);
    const [row] = rows || [];
    const state = row?.state?.at ? scanState(row) : initial();
    const enabled = process.env.KEEL_RESEARCH_ENABLED === "1";
    state.research = enabled
      ? await researchStatus(db(AbortSignal.timeout(1500)), true).catch(() => ({ status: "Unavailable" }))
      : { status: "Disabled" };
    return Response.json({ state, message: row?.state?.at ? "" : "Waiting for first cycle", fetchedAt: Date.now() }, { headers });
  } catch {
    return Response.json({ error: "Unavailable" }, { status: 503, headers });
  }
}
