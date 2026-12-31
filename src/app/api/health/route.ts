import { localWorkerEnabled, webhookCutoverRawOnly } from "@/lib/runtime-switches";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDatabase } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { aiFailOpen } from "@/lib/engine.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

/** Quick database-only liveness and freshness. Detailed analytics are deliberately
 * absent, not silently reported healthy. Public health must not invoke providers. */
export async function GET() {
  const started = Date.now();
  const runtimeFlags={webhookCutoverRawOnly:webhookCutoverRawOnly(),localWorkerEnabled:localWorkerEnabled()};
  try {
    const handle = await getDatabase();
    const row = asRows<Record<string, unknown>>(await handle.db.execute(sql`
      SELECT
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('route', route, 'started_at', started_at, 'finished_at', finished_at)), '[]'::jsonb)
         FROM (SELECT route, started_at, finished_at FROM pipeline_runs ORDER BY route LIMIT 100) r) runs,
        (SELECT COALESCE(jsonb_object_agg(type, n), '{}'::jsonb)
         FROM (SELECT type, count(*)::int n FROM pipeline_jobs WHERE status='pending' GROUP BY type LIMIT 100) j) pending_by_type,
        (SELECT max(last_polled_at) FROM wallets WHERE enabled) last_wallet_poll_at,
        (SELECT ingested_at FROM raw_events ORDER BY ingested_at DESC LIMIT 1) last_ingest_at,
        (SELECT first_seen_at FROM tokens ORDER BY first_seen_at DESC NULLS LAST LIMIT 1) last_token_at
    `))[0];
    if (!row) throw new Error("missing health snapshot");
    const pending = row.pending_by_type && typeof row.pending_by_type === "object"
      ? row.pending_by_type as Record<string, number> : {};
    const ai = aiFailOpen();
    return NextResponse.json({
      ok: !ai, ...runtimeFlags, scope: "database_liveness", endToEnd: "not_evaluated", database: handle.mode, aiFailOpen: ai, latencyMs: Date.now() - started,
      runs: row.runs, queue: { pending: Object.values(pending).reduce((a,b)=>a+Number(b),0) },
      depthByType: Object.fromEntries(Object.entries(pending).map(([type,n])=>[type,{pending:n}])),
      ingest: { lastWalletPollAt: row.last_wallet_poll_at, lastIngestAt: row.last_ingest_at, lastNewTokenAt: row.last_token_at },
      watchingFreshness: null, dataQuality: null, socialHealth: null, aiCost: null, priceDrift: null,
      detail: "Lightweight DB liveness only; provider drift and full-history diagnostics are not evaluated here."
    }, { status: ai ? 503 : 200, headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ ok: false, ...runtimeFlags, scope: "database_liveness", endToEnd: "not_evaluated", error: "Database health unavailable", aiFailOpen: aiFailOpen() }, { status: 503 });
  }
}
