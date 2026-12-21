import { sql } from "drizzle-orm";
import { cronAuthorized, cronAuthHeaders, cronOrigin, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runLiveStep } from "@/lib/live/step";
import { refreshIntelLive } from "@/lib/intel/capture";
import { CRON_HARD_DEADLINE_MS, withCronDeadline } from "@/lib/logic/cron-deadline";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** One live run at a time: claim pipeline_runs('live') unless a run started < 150s ago is still unfinished. */
async function tryLiveLease(db: AppDb): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('live', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at < now() - interval '150 seconds'
    RETURNING route`));
  return rows.length > 0;
}

/**
 * Live prices + OHLCV peaks only (no queue, no Helius). Kicked after every poll/gains/recheck cron
 * (see kickLive). External schedulers that only send Bearer CRON_SECRET are rejected.
 */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, async (db) => {
    if (!(await tryLiveLease(db))) return { skipped: "another live run is active" };
    const started = Date.now();
    let kicked=false;
    async function kickDiamond(){
      if(kicked||process.env.VERCEL_ENV!=="production")return;
      const secret=process.env.CRON_SECRET?.trim();
      if(!secret)return;
      try{
        const response=await fetch(cronOrigin(request)+"/api/cron/diamond-capture?background=1", {
          headers:cronAuthHeaders(secret),cache:"no-store",signal:AbortSignal.timeout(4_000)
        });
        kicked=response.ok;
        if(!kicked)console.warn("[diamond] kick rejected",response.status);
      }catch{console.warn("[diamond] kick unavailable");}
    }
    try {
      const raced = await withCronDeadline(async () => {
        // Cap intel + live under the 100s hard deadline so finally can mark the run finished
        // before Vercel kills the isolate at 120s.
        const intel = await refreshIntelLive(db, { maxOhlcv: 5, deadline: started + 20_000 }).catch(() => null);
        const live = await runLiveStep(db, {
          maxOhlcv: 12, deadline: Math.min(started + 90_000, Date.now() + 80_000),
          priceDeadline: started+65_000,
          afterPrices: kickDiamond,
        });
        return { ...live, intel, diamond: kicked ? "accepted" : "not accepted" };
      });
      if (raced.timedOut) {
        console.warn(`[keel] live hit ${CRON_HARD_DEADLINE_MS}ms hard deadline; marking finish`);
        return { skipped: "deadline", timedOut: true };
      }
      return raced.value;
    } finally {
      // Attempt the capture even if price refresh failed before its callback.
      await kickDiamond();
      await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'live'`);
    }
  });
}
