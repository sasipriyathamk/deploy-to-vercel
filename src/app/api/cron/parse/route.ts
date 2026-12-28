import { runK3 } from "@/lib/k3";
import { after } from "next/server";
import { sql } from "drizzle-orm";
import { cronAuthorized, unauthorized, withDb } from "@/lib/http";
import { processQueue } from "@/lib/pipeline";
import { markPipelineRun } from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;

const PARSE_RUN_BUDGET_MS = 200_000;

/** One parse run at a time: own lease on pipeline_runs('parse'), stale after 230s. */
async function tryParseLease(db: Parameters<typeof processQueue>[0]): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('parse', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at < now() - interval '230 seconds'
    RETURNING route`));
  return rows.length > 0;
}

/** Dedicated queue drain (parse_rpc backlog included). Uses the shared Helius gate. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return withDb(async (db) => {
    if (!(await tryParseLease(db))) return { route: "parse", skipped: "another parse run is active" };
    try {
      const queue = await processQueue(db, 12, PARSE_RUN_BUDGET_MS);
      if (process.env.KEEL_K3_ENABLED === "1") after(() => runK3(db));
      return { route: "parse", queue };
    } finally {
      await markPipelineRun(db, "parse", "finish");
    }
  });
}
