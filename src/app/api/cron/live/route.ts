import { sql } from "drizzle-orm";
import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runLiveStep } from "@/lib/live/step";
import { refreshIntelLive } from "@/lib/intel/capture";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** One live run at a time: claim pipeline_runs('live') unless a run started < 60s ago is still unfinished. */
async function tryLiveLease(db: AppDb): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('live', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at < now() - interval '60 seconds'
    RETURNING route`));
  return rows.length > 0;
}

/**
 * Live prices + OHLCV peaks only (no queue, no Helius). Kicked after every poll/gains/recheck cron
 * (see kickLive) and safe to point an external scheduler at directly.
 */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, async (db) => {
    if (!(await tryLiveLease(db))) return { skipped: "another live run is active" };
    try {
      // Keel Intel first: prices + a few candle reads for the peak since entry (never throws into the live step).
      const intel = await refreshIntelLive(db, { maxOhlcv: 5, deadline: Date.now() + 15_000 }).catch(() => null);
      const live = await runLiveStep(db, { maxOhlcv: 12, deadline: Date.now() + 45_000 });
      return { ...live, intel };
    } finally {
      await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'live'`);
    }
  });
}
