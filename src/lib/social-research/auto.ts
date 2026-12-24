/**
 * Automatic social research for every new Keel lock or relock.
 * Idempotent: skips any lock whose mint already has a social_reports row with fetched_at >= locked_at.
 * Reuses social_research_budget (100/day) and social_research_guard (10m per-mint cooldown).
 */
import { after } from "next/server";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { cronAuthHeaders, cronOrigin, HttpError } from "@/lib/http";
import { fetchSocialResearch } from "./run";
import { DAILY_FETCH_CAP } from "./types";

/** Cutoff: 3:00 PM IST on Dec 24, 2026 (ignores ~100 older locks; no backfill). */
export const AUTO_SOCIAL_DEFAULT_SINCE = "2026-12-24T09:30:00Z";
const DEFAULT_BATCH_LIMIT = 3;
const DEFAULT_BUDGET_MS = 55_000;
const DAY_MS = 86_400_000;

export type AutoSocialResult = {
  since: string;
  candidates: number;
  processed: number;
  skippedAlreadyCovered: number;
  budgetExhausted: boolean;
  errors: string[];
  mints: string[];
};

export async function runAutoSocialLocks(
  db: AppDb,
  opts: { mint?: string | null; limit?: number; budgetMs?: number } = {},
): Promise<AutoSocialResult> {
  const since = process.env.AUTO_SOCIAL_SINCE?.trim() || AUTO_SOCIAL_DEFAULT_SINCE;
  const key = process.env.MONID_API_KEY?.trim();
  if (!key) {
    return { since, candidates: 0, processed: 0, skippedAlreadyCovered: 0, budgetExhausted: false, errors: ["MONID_API_KEY missing"], mints: [] };
  }

  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_BATCH_LIMIT, 5));
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);

  let rows: { mint: string; locked_at: unknown }[] = [];
  let skippedAlreadyCovered = 0;

  if (opts.mint) {
    const [lock] = asRows<{ mint: string; locked_at: unknown; covered: unknown }>(await db.execute(sql`
      SELECT c.mint, c.locked_at,
        EXISTS (
          SELECT 1 FROM social_reports r
          WHERE r.mint = c.mint AND r.fetched_at >= c.locked_at
        ) AS covered
      FROM conf80_locks c
      WHERE c.mint = ${opts.mint}
      LIMIT 1
    `));
    if (!lock) {
      return { since, candidates: 0, processed: 0, skippedAlreadyCovered: 0, budgetExhausted: false, errors: ["lock not found"], mints: [] };
    }
    if (lock.covered === true) {
      skippedAlreadyCovered = 1;
    } else {
      rows = [{ mint: lock.mint, locked_at: lock.locked_at }];
    }
  } else {
    rows = asRows<{ mint: string; locked_at: unknown }>(await db.execute(sql`
      SELECT c.mint, c.locked_at
      FROM conf80_locks c
      WHERE c.locked_at >= ${since}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM social_reports r
          WHERE r.mint = c.mint AND r.fetched_at >= c.locked_at
        )
        AND NOT EXISTS (
          SELECT 1 FROM social_research_guard g
          WHERE g.mint = c.mint AND g.attempted_at > now() - interval '10 minutes'
        )
      ORDER BY c.locked_at DESC
      LIMIT ${limit}
    `));
  }

  let processed = 0;
  let budgetExhausted = false;
  const errors: string[] = [];
  const mints: string[] = [];

  for (const row of rows) {
    if (Date.now() >= deadline) break;
    try {
      await fetchSocialResearch(db, key, row.mint);
      processed += 1;
      mints.push(row.mint);
    } catch (error) {
      if (error instanceof HttpError && error.status === 429) {
        if (/100 fetches a day/i.test(error.message)) {
          budgetExhausted = true;
          break;
        }
        // Per-mint 10-min cooldown race with another worker: skip cleanly.
        continue;
      }
      const msg = error instanceof Error ? error.message.slice(0, 140) : "error";
      errors.push(`${row.mint}: ${msg}`);
    }
  }

  return { since, candidates: rows.length, processed, skippedAlreadyCovered, budgetExhausted, errors, mints };
}

/** Fire-and-forget kick from /api/cron/poll so social collection never blocks lock processing. */
export function kickSocialLocks(request: Request): void {
  if (process.env.AUTO_SOCIAL_DISABLED === "1") return;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = cronOrigin(request);
  after(async () => {
    try {
      await fetch(`${origin}/api/cron/social-locks?background=1`, {
        headers: secret ? cronAuthHeaders(secret) : {},
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Next poll cron kicks again.
    }
  });
}

export type SocialHealth = {
  lastFetchedAt: string | null;
  hoursSinceLastFetch: number | null;
  locksLast6h: number;
  stale: boolean;
  dailyFetches: number;
  dailyCap: number;
};

export async function loadSocialHealth(db: Pick<AppDb, "execute">): Promise<SocialHealth> {
  const day = Math.floor(Date.now() / DAY_MS);
  const [srRes, lockRes, budRes] = await Promise.all([
    db.execute(sql`SELECT max(fetched_at) AS last_at FROM social_reports`),
    db.execute(sql`SELECT count(*)::int AS n FROM conf80_locks WHERE locked_at >= now() - interval '6 hours'`),
    db.execute(sql`SELECT day_bucket, daily_fetches FROM social_research_budget WHERE id = 1`),
  ]);
  const lastAt = asDate(asRows<{ last_at: unknown }>(srRes)[0]?.last_at);
  const hoursSince = lastAt ? Math.round(((Date.now() - lastAt.getTime()) / 3_600_000) * 100) / 100 : null;
  const locksLast6h = asNumber(asRows<{ n: unknown }>(lockRes)[0]?.n) ?? 0;
  const budRow = asRows<{ day_bucket: unknown; daily_fetches: unknown }>(budRes)[0];
  const dailyFetches = Number(budRow?.day_bucket) === day ? (asNumber(budRow?.daily_fetches) ?? 0) : 0;
  const stale = locksLast6h > 0 && (hoursSince == null || hoursSince >= 6);
  return {
    lastFetchedAt: lastAt ? lastAt.toISOString() : null,
    hoursSinceLastFetch: hoursSince,
    locksLast6h,
    stale,
    dailyFetches,
    dailyCap: DAILY_FETCH_CAP,
  };
}
