import { quarantinedPeak } from "@/lib/conf80/integrity";
import { sql } from "drizzle-orm";
import { getDb, type AppDb } from "@/lib/db";
import { asRows, asDate, asJson, asNumber } from "@/lib/db/rows";
import { buildHistoryReport, type HistoryReport, type LockInput, type Observation } from "./analytics";

type Row = Record<string, unknown>;
function timestamp(value: unknown): string | null {
  return asDate(value)?.toISOString() ?? null;
}
function parseObservations(value: unknown): Observation[] {
  const rows = asJson<unknown[][]>(value);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(r => {
    if (!Array.isArray(r)) return [];
    const at = asNumber(r[0]);
    if (at == null) return [];
    return [{ at, price: asNumber(r[1]), mc: asNumber(r[2]) }];
  });
}

/**
 * Only locks and the timestamped score readings already archived in Postgres.
 * No provider calls. No private notes, wallet identifiers, or raw score details
 * are selected. The archive record's JSON key presence distinguishes old
 * databases lacking the milestone column from a supported but unset milestone.
 */
export async function readHistory(db: AppDb, now = Date.now()): Promise<HistoryReport> {
  const nowISO = new Date(now).toISOString();
  const [lockResult, reviewResult] = await Promise.all([
    db.execute(sql`
      WITH events AS MATERIALIZED (
        SELECT p.*, e.body IS NOT NULL AS archived,
          CASE WHEN e.body IS NULL THEN true ELSE e.body ? 'hit_2x_at' END AS milestone_known
        FROM keel_archive.lock_proof p
        LEFT JOIN keel_archive.evidence e
          ON e.origin=p.origin AND e.kind='conf80_locks' AND e.mint=p.mint
        WHERE p.locked_at <= ${nowISO}::timestamptz
      ), distinct_events AS MATERIALIZED (
        SELECT DISTINCT ON (mint,locked_at) *
        FROM events
        ORDER BY mint,locked_at,milestone_known DESC,last_updated_at DESC NULLS LAST,archived DESC,origin
      ), ordered AS (
        SELECT d.*, lead(locked_at) OVER (PARTITION BY mint ORDER BY locked_at) next_lock_at,
          row_number() OVER (PARTITION BY mint ORDER BY locked_at) n
        FROM distinct_events d
      ), counts AS MATERIALIZED (
        SELECT count(*) event_count,
          count(*) FILTER (WHERE archived) archive_event_count,
          count(*) FILTER (WHERE NOT archived) current_event_count
        FROM distinct_events p WHERE NOT ${sql.raw(quarantinedPeak("p"))}
      )
      SELECT p.origin,p.mint,p.symbol,p.locked_at,p.next_lock_at,p.entry_confidence,
        p.entry_mcap_usd,p.entry_price_usd,p.entry_liq_usd,p.peak_mcap_usd,p.peak_at,
        p.hit_2x_at,p.milestone_known,d.status review_status,
        coalesce(d.updated_at,d.created_at) review_at,counts.*,
        q.samples
      FROM ordered p CROSS JOIN counts
      LEFT JOIN keel_deepnets_reviews d ON d.mint=p.mint AND d.updated_at<=${nowISO}::timestamptz
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_array(
          extract(epoch from s.observed_at)::float8*1000,s.price_usd,s.mcap_usd
        ) ORDER BY s.observed_at) AS samples
        FROM (
          SELECT DISTINCT ON (h.observed_at) h.observed_at,h.price_usd,h.mcap_usd
          FROM token_score_history h
          WHERE h.mint=p.mint AND h.observed_at>p.locked_at
            AND h.observed_at<=least(p.locked_at+interval '7 days',${nowISO}::timestamptz)
            AND (p.next_lock_at IS NULL OR h.observed_at<p.next_lock_at)
            AND (p.entry_mcap_usd BETWEEN 11000 AND 600000)
            AND p.entry_confidence BETWEEN 80 AND 100
            AND ((h.price_usd>0) OR (h.mcap_usd>0))
            AND (
              (p.archived AND h.metrics->>'archive_origin'=p.origin) OR
              (NOT p.archived AND NOT coalesce(h.metrics ? 'archive_origin',false))
            )
          ORDER BY h.observed_at, (h.price_usd>0) DESC NULLS LAST, h.id DESC
        ) s
      ) q ON true
      WHERE p.n=1 AND NOT ${sql.raw(quarantinedPeak("p"))}
      ORDER BY p.locked_at DESC,p.mint
    `),
    db.execute(sql`
      SELECT status,count(*) count
      FROM keel_deepnets_reviews
      WHERE updated_at<=${nowISO}::timestamptz
      GROUP BY status
    `),
  ]);
  const raw = asRows<Row>(lockResult);
  const first = raw[0];
  const counts = {
    eventCount: asNumber(first?.event_count) ?? 0,
    archiveEventCount: asNumber(first?.archive_event_count) ?? 0,
    currentEventCount: asNumber(first?.current_event_count) ?? 0,
  };
  const inputs: LockInput[] = raw.flatMap(r => {
    const lockedAt = timestamp(r.locked_at);
    if (lockedAt === null) return [];
    return [{
      mint: String(r.mint), symbol: r.symbol == null ? null : String(r.symbol),
      origin: String(r.origin), lockedAt, nextLockAt: timestamp(r.next_lock_at),
      confidence: asNumber(r.entry_confidence), entryMc: asNumber(r.entry_mcap_usd),
      entryPrice: asNumber(r.entry_price_usd), entryLiquidity: asNumber(r.entry_liq_usd),
      peakMc: asNumber(r.peak_mcap_usd), peakAt: timestamp(r.peak_at),
      hit2xAt: timestamp(r.hit_2x_at), milestoneKnown: r.milestone_known === true,
      reviewStatus: r.review_status == null ? null : String(r.review_status),
      reviewAt: timestamp(r.review_at), samples: parseObservations(r.samples),
    }];
  });
  const reviewCounts = Object.fromEntries(asRows<Row>(reviewResult).map(r => [String(r.status), asNumber(r.count) ?? 0]));
  return buildHistoryReport(inputs, counts, reviewCounts, now);
}

// Deduplicate concurrent requests on each server instance. A short-lived read
// cache accommodates newly recorded locks without causing per-page DB reads.
const TTL_MS = 5 * 60_000;
let cache: { until: number; data: Promise<HistoryReport> } | undefined;
export function loadHistory(): Promise<HistoryReport> {
  const now = Date.now();
  if (cache && cache.until > now) return cache.data;
  const data = getDb().then(db => readHistory(db, now)).catch(error => {
    if (cache?.data === data) cache = undefined;
    throw error;
  });
  cache = { until: now + TTL_MS, data };
  return data;
}
