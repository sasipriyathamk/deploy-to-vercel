import { sql } from "drizzle-orm";
import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { refreshOmegaInputs } from "@/lib/omega/refresh";
import { asRows } from "@/lib/db/rows";
import { tryDrainLease, releaseDrainLease } from "@/lib/db/repo";
import type { AppDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function lease(db: AppDb): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('omega', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE pipeline_runs.finished_at IS NOT NULL OR pipeline_runs.started_at < now() - interval '150 seconds'
    RETURNING route`));
  return rows.length > 0;
}

/** Keeps Omega's price, liquidity and confidence inputs fresh for tokens bought by tracked wallets in the last 24h. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return runCronMaybeInBackground(request, async (db) => {
    const holder="omega:"+crypto.randomUUID();
    if (!(await tryDrainLease(db,holder))) return { skipped: "shared drain lease busy" };
    try {
      if (!(await lease(db))) return { skipped: "another omega refresh is active" };
      try {
      return await refreshOmegaInputs(db, Date.now() + 80_000);
      } finally {
        await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'omega'`);
      }
    } finally { await releaseDrainLease(db,holder); }
  });
}
