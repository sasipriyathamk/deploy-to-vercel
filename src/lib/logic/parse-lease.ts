import { sql } from "drizzle-orm";
import { asRows } from "@/lib/db/rows";
import type { AppDb } from "@/lib/db";

/** One parse run at a time: own lease on pipeline_runs('parse'), stale after 260s. */
export async function tryParseLease(db: AppDb): Promise<string | null> {
  const rows = asRows<{ claimed_at: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('parse', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at < now() - interval '260 seconds'
    RETURNING started_at::text AS claimed_at`));
  return rows[0]?.claimed_at ?? null;
}

export async function releaseParseLease(db:AppDb, claimedAt:string):Promise<void>{
  await db.execute(sql`UPDATE pipeline_runs SET finished_at=now() WHERE route='parse' AND started_at=${claimedAt}::timestamptz`);
}
