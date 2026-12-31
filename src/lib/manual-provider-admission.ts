import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { asRows } from "@/lib/db/rows";
import type { AppDb } from "@/lib/db";
import { writeAuth } from "@/lib/write-auth";

/** No caller-controlled scope or cap. PostgreSQL's conflicting-row lock serializes
 * reservations across routes, users, mints and Vercel instances. Admission, not
 * completion, consumes capacity. Missing schema/DB errors never allow provider work.
 * These are anchored 5-minute/24-hour request windows, not claims about provider calls. */
export async function reserveManualProvider(db: Pick<AppDb, "execute">): Promise<boolean> {
  const rows = asRows(await db.execute(sql`
    INSERT INTO public.manual_provider_admissions AS a
      (scope, short_started_at, short_used, day_started_at, day_used)
    VALUES ('interactive-paid', statement_timestamp(), 1, statement_timestamp(), 1)
    ON CONFLICT (scope) DO UPDATE SET
      short_started_at = CASE WHEN a.short_started_at <= statement_timestamp() - interval '5 minutes' THEN statement_timestamp() ELSE a.short_started_at END,
      short_used = CASE WHEN a.short_started_at <= statement_timestamp() - interval '5 minutes' THEN 1 ELSE a.short_used+1 END,
      day_started_at = CASE WHEN a.day_started_at <= statement_timestamp() - interval '24 hours' THEN statement_timestamp() ELSE a.day_started_at END,
      day_used = CASE WHEN a.day_started_at <= statement_timestamp() - interval '24 hours' THEN 1 ELSE a.day_used+1 END
    WHERE a.short_started_at <= statement_timestamp()
      AND a.day_started_at <= statement_timestamp()
      AND (a.short_started_at <= statement_timestamp() - interval '5 minutes' OR a.short_used < 3)
      AND (a.day_started_at <= statement_timestamp() - interval '24 hours' OR a.day_used < 20)
    RETURNING scope
  `));
  return rows.length === 1 && (rows[0] as {scope?:string}).scope === "interactive-paid";
}
const response = (error: string, status: number) => NextResponse.json({ ok:false, error }, { status, headers: { "Cache-Control":"no-store" } });

export async function admitManualProvider(request: Request, open: () => Promise<AppDb>): Promise<{ db:AppDb } | { denied:NextResponse }> {
  if (writeAuth(request) !== "ok") return { denied:response("Unauthorized.",401) };
  try {
    const db = await open();
    if (!await reserveManualProvider(db)) return { denied:response("Interactive research request cap reached. Try again later.",429) };
    return { db };
  } catch { return { denied:response("Interactive research unavailable: admission storage unavailable.",503) }; }
}
