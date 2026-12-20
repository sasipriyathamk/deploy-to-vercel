import { captureDiamond } from "@/lib/diamond/journal";
import { sql } from "drizzle-orm";
import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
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
    try {
      const raced = await withCronDeadline(async () => {
        // Cap intel + live under the 100s hard deadline so finally can mark the run finished
        // before Vercel kills the isolate at 120s.
        const intel = await refreshIntelLive(db, { maxOhlcv: 5, deadline: started + 20_000 }).catch(() => null);
        let diamond: unknown = { skipped: "deadline" };
        const live = await runLiveStep(db, {
          maxOhlcv: 12, deadline: Math.min(started + 90_000, Date.now() + 80_000),
          priceDeadline: started+65_000,
          afterPrices: async () => {
            if (Date.now()-started<78_000) diamond=await captureDiamond(db).catch(()=>({skipped:"capture failed"}));
          },
        });
        return { ...live, intel, diamond };
      });
      if (raced.timedOut) {
        console.warn(`[keel] live hit ${CRON_HARD_DEADLINE_MS}ms hard deadline; marking finish`);
        return { skipped: "deadline", timedOut: true };
      }
      return raced.value;
    } finally {
      await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'live'`);
    }
  });
}
