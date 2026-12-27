import { unstable_cache } from "next/cache";
import { db } from "../../../../lib/store.mjs";
import { trajectorySql } from "../../../../lib/research/trajectory.mjs";

export const dynamic = "force-dynamic";
const recent = unstable_cache(
  () => db(AbortSignal.timeout(1800))(trajectorySql),
  ["agent-trajectory-v1"], { revalidate: 60 }
);

export async function GET() {
  if (process.env.KEEL_RESEARCH_ENABLED !== "1" || process.env.KEEL_RESEARCH_MEMORY !== "1")
    return Response.json([]);
  try {
    return Response.json(await recent(), { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json([], { status: 503 });
  }
}
