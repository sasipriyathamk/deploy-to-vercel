import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asJson, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { blankToNull, httpsUrl } from "@/lib/logic/metadata";
import { proEvidence, proEvidenceOrder } from "./evidence";
import { PRO_MIN_CONFIDENCE } from "./readings";
import { PRO_PAPER_OUTCOMES, PRO_STOP_MULTIPLE, PRO_TAKE_PROFIT_MULTIPLE } from "./paper-rules";

const GROUPS = {
  day: sql`to_char(entry_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`,
  confidence: sql`confidence::text`,
  marketCap: sql`CASE WHEN entry_mcap IS NULL THEN 'Unknown' WHEN entry_mcap < 10000 THEN '0–10K'
    WHEN entry_mcap < 25000 THEN '10–25K' WHEN entry_mcap < 50000 THEN '25–50K'
    WHEN entry_mcap < 100000 THEN '50–100K' WHEN entry_mcap < 250000 THEN '100–250K'
    WHEN entry_mcap < 500000 THEN '250–500K' ELSE '500K+' END`,
  age: sql`CASE WHEN age_hours IS NULL THEN 'Unknown' WHEN age_hours < 1 THEN 'Under 1h'
    WHEN age_hours < 6 THEN '1–6h' WHEN age_hours < 24 THEN '6–24h'
    WHEN age_hours < 72 THEN '1–3d' WHEN age_hours < 168 THEN '3–7d' ELSE '7d+' END`,
};
const GROUP_ORDER = {
  day: sql`bucket DESC`,
  confidence: sql`max(confidence) DESC`,
  marketCap: sql`min(entry_mcap) ASC NULLS LAST`,
  age: sql`min(age_hours) ASC NULLS LAST`,
};
const TRADE_SORT = {
  entryAt: sql`entry_at`, confidence: sql`confidence`, marketCap: sql`entry_mcap`,
  age: sql`age_hours`, exitAt: sql`exit_at`, return: sql`return_pct`,
  peak: sql`peak_multiple`, timeToPeak: sql`time_to_peak_hours`, holdTime: sql`holding_hours`, outcome: sql`outcome`,
};
const BUCKET_SORT = {
  winRate: sql`win_rate`, alerts: sql`alerts`, closed: sql`closed`, wins: sql`wins`,
  losses: sql`losses`, averageReturn: sql`average_return_pct`, profitFactor: sql`profit_factor`,
};

function numeric(query: URLSearchParams, key: string, min: number, max: number, integer = false) {
  const value = query.get(key);
  if (value == null) return null;
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    throw new HttpError(400, `Invalid ${key}.`);
  }
  return parsed;
}

function choose<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  if (value == null) return fallback;
  if (!(options as readonly string[]).includes(value)) throw new HttpError(400, `Invalid selection: ${value}.`);
  return value as T;
}

function day(value: string | null, name: string) {
  if (value == null) return null;
  const parsed = new Date(value + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value || value.startsWith("0000")) {
    throw new HttpError(400, `Use YYYY-MM-DD for ${name}.`);
  }
  return value;
}

function keys<T extends Record<string, unknown>>(value: T) { return Object.keys(value) as (keyof T & string)[]; }

export function parseProStatsQuery(query: URLSearchParams) {
  const filter: SQL[] = [];
  const group = choose(query.get("group"), keys(GROUPS), "day");
  const sort = choose(query.get("sort"), keys(TRADE_SORT), "entryAt");
  const groupSort = choose(query.get("groupSort"), ["bucket", ...keys(BUCKET_SORT)] as const, "bucket");
  const order = choose(query.get("order"), ["asc", "desc"] as const, "desc");
  const groupOrder = choose(query.get("groupOrder"), ["asc", "desc"] as const, "desc");
  const from = day(query.get("from"), "from");
  const to = day(query.get("to"), "to");
  const days = numeric(query, "days", 1, 3650, true);
  if (from && to && from > to) throw new HttpError(400, "from must be on or before to.");
  if (days != null) filter.push(sql`entry_at >= now() - ${days}::int * interval '1 day'`);
  if (from) filter.push(sql`entry_at >= (${from}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  if (to) filter.push(sql`entry_at < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  for (const [name, column, min, max, integer] of [
    ["Confidence", sql`confidence`, 0, 100, true],
    ["MarketCap", sql`entry_mcap`, 0, 1e15, false],
    ["AgeHours", sql`age_hours`, 0, 1e6, false],
  ] as const) {
    const lower = numeric(query, `min${name}`, min, max, integer);
    const upper = numeric(query, `max${name}`, min, max, integer);
    if (lower != null && upper != null && lower > upper) throw new HttpError(400, `Invalid ${name} range.`);
    if (lower != null) filter.push(sql`${column} >= ${lower}`);
    if (upper != null) filter.push(sql`${column} <= ${upper}`);
  }
  const coverage = choose(query.get("coverage"), ["all", "intel", "snapshot"] as const, "all");
  if (coverage === "intel") filter.push(sql`in_intel`);
  if (coverage === "snapshot") filter.push(sql`has_snapshot`);
  const outcomes = query.getAll("outcome").map((value) => choose(value, PRO_PAPER_OUTCOMES, "open"));
  if (outcomes.length) filter.push(sql`outcome IN (${sql.join([...new Set(outcomes)].map((o) => sql`${o}`), sql`, `)})`);
  return {
    group, filter, sorting: sql`${TRADE_SORT[sort]} ${order === "asc" ? sql`ASC` : sql`DESC`} NULLS LAST, mint ASC`,
    // Group aggregates are ordered after computing them, across the full selection.
    bucketSort: groupSort === "bucket" ? sql`bucket_order ASC, bucket ASC` :
      sql`${BUCKET_SORT[groupSort]} ${groupOrder === "asc" ? sql`ASC` : sql`DESC`} NULLS LAST, bucket ASC`,
    limit: numeric(query, "limit", 1, 100, true) ?? 40,
    offset: numeric(query, "offset", 0, 100_000, true) ?? 0,
  };
}

const aggregate = sql`
  count(*)::int AS alerts,
  count(*) FILTER (WHERE outcome IN ('win', 'loss'))::int AS closed,
  count(*) FILTER (WHERE outcome = 'win')::int AS wins,
  count(*) FILTER (WHERE outcome = 'loss')::int AS losses,
  count(*) FILTER (WHERE outcome = 'open')::int AS open,
  count(*) FILTER (WHERE outcome = 'unpriced')::int AS unpriced,
  count(*) FILTER (WHERE outcome = 'pending')::int AS pending,
  count(*) FILTER (WHERE outcome = 'ambiguous')::int AS ambiguous,
  count(*) FILTER (WHERE target_at IS NOT NULL)::int AS hit_2x,
  count(*) FILTER (WHERE in_intel)::int AS intel_alerts,
  count(*) FILTER (WHERE has_snapshot)::int AS snapshot_alerts,
  count(*) FILTER (WHERE outcomes_checked_at IS NOT NULL)::int AS indexed_alerts,
  100.0 * count(*) FILTER (WHERE outcome = 'win') / NULLIF(count(return_pct), 0) AS win_rate,
  avg(return_pct) AS average_return_pct,
  avg(return_pct) FILTER (WHERE outcome = 'win') AS average_win_pct,
  avg(return_pct) FILTER (WHERE outcome = 'loss') AS average_loss_pct,
  COALESCE(sum(return_pct) FILTER (WHERE outcome = 'win'), 0) /
    NULLIF(abs(sum(return_pct) FILTER (WHERE outcome = 'loss')), 0) AS profit_factor,
  avg(holding_hours) AS average_holding_hours,
  avg((peak_multiple - 1) * 100) AS average_peak_gain_pct,
  avg(time_to_peak_hours) AS average_time_to_peak_hours,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY peak_multiple) AS median_peak_multiple
`;

export type ProStatsSummary = {
  alerts: number; closed: number; wins: number; losses: number; open: number;
  intel_alerts: number; snapshot_alerts: number; indexed_alerts: number;
  unpriced: number; pending: number; ambiguous: number; hit_2x: number; win_rate: number | null;
  average_return_pct: number | null; average_win_pct: number | null; average_loss_pct: number | null;
  profit_factor: number | null; average_holding_hours: number | null; average_peak_gain_pct: number | null;
  average_time_to_peak_hours: number | null; median_peak_multiple: number | null;
};

type ProStatsTrade = {
  mint: string; symbol: string | null; name: string | null; image_url: string | null; entry_at: string;
  in_intel: boolean; has_snapshot: boolean; in_directory: boolean; source: string;
  confidence: number; entry_mcap: number | null; latest_mcap: number | null;
  age_hours: number | null; outcome: typeof PRO_PAPER_OUTCOMES[number]; return_pct: number | null;
  peak_multiple: number | null; time_to_peak_hours: number | null;
};

export async function loadProStats(db: AppDb, options: ReturnType<typeof parseProStatsQuery>) {
  const { group, filter, sorting, bucketSort, limit, offset } = options;
  const evidence = await proEvidence(db);
  const row = asRows<{ summary: unknown; groups: unknown; trades: unknown; last_sweep_at: Date | string | null }>(await db.execute(sql`
    WITH evidence AS MATERIALIZED (
      SELECT mint, at, confidence, source, rank, ref, mcap, symbol, name, retained FROM (${evidence}) e
    ), first_observed AS (
      SELECT DISTINCT ON (mint) mint, at, confidence, source, rank, ref, mcap, symbol, name
      FROM evidence ORDER BY mint, ${proEvidenceOrder}
    ), snapshot_coverage AS (
      SELECT DISTINCT mint FROM evidence WHERE source = 'capture'
    ), classified AS (
      SELECT q.mint, COALESCE(t.symbol, q.symbol, a.symbol) AS symbol,
        COALESCE(t.name, q.name, a.name) AS name, t.image_url,
        q.at AS entry_at, q.confidence, q.mcap AS entry_mcap, q.source,
        (i.mint IS NOT NULL OR COALESCE(saved.was_intel, false)) AS in_intel,
        (s.mint IS NOT NULL OR COALESCE(saved.had_snapshot, false)) AS has_snapshot,
        (t.mint IS NOT NULL) AS in_directory,
        a.outcomes_checked_at, a.target_at, a.target_mcap, a.stop_at, a.stop_mcap, a.latest_at, a.latest_mcap,
        a.peak_at, a.peak_mcap, a.peak_mcap / NULLIF(q.mcap, 0) AS peak_multiple,
        CASE WHEN a.peak_at > q.at THEN extract(epoch FROM (a.peak_at - q.at))::float8 / 3600 END AS time_to_peak_hours,
        extract(epoch FROM (q.at - COALESCE(
          CASE WHEN t.pair_created_at <= q.at THEN t.pair_created_at END,
          CASE WHEN t.first_seen_at <= q.at THEN t.first_seen_at END)))::float8 / 3600 AS age_hours,
        CASE
          WHEN q.mcap IS NULL THEN 'unpriced'
          WHEN a.outcomes_checked_at IS NULL THEN 'pending'
          WHEN a.target_at IS NOT NULL AND a.target_at = a.stop_at THEN 'ambiguous'
          WHEN a.target_at IS NOT NULL AND (a.stop_at IS NULL OR a.target_at < a.stop_at) THEN 'win'
          WHEN a.stop_at IS NOT NULL THEN 'loss'
          ELSE 'open'
        END AS outcome
      FROM first_observed q
      LEFT JOIN pro_suggested_alerts a ON a.mint = q.mint AND (a.entry_at, a.rank, a.ref) = (q.at, q.rank, q.ref)
        AND a.entry_mcap IS NOT DISTINCT FROM q.mcap
      LEFT JOIN tokens t ON t.mint = q.mint
      LEFT JOIN pro_suggested_alerts saved ON saved.mint = q.mint
      LEFT JOIN intel_entries i ON i.mint = q.mint
      LEFT JOIN snapshot_coverage s ON s.mint = q.mint
    ), exits AS (
      SELECT *,
        CASE outcome WHEN 'win' THEN target_at WHEN 'loss' THEN stop_at END AS exit_at,
        CASE outcome WHEN 'win' THEN target_mcap WHEN 'loss' THEN stop_mcap END AS exit_mcap
      FROM classified
    ), selected AS MATERIALIZED (
      SELECT *, ${GROUPS[group]} AS bucket,
        (exit_mcap / NULLIF(entry_mcap, 0) - 1) * 100 AS return_pct,
        extract(epoch FROM exit_at - entry_at)::float8 / 3600 AS holding_hours
      FROM exits ${filter.length ? sql`WHERE ${sql.join(filter, sql` AND `)}` : sql``}
    ), buckets AS (
      SELECT bucket, row_number() OVER (ORDER BY ${GROUP_ORDER[group]}) AS bucket_order, ${aggregate}
      FROM selected GROUP BY bucket
    )
    SELECT
      (SELECT last_success_at FROM pro_alert_sweep WHERE id = 1) AS last_sweep_at,
      (SELECT to_jsonb(s) FROM (SELECT ${aggregate} FROM selected) s) AS summary,
      (SELECT jsonb_agg(to_jsonb(b) - 'bucket_order' ORDER BY ${bucketSort}) FROM buckets b) AS groups,
      (SELECT jsonb_agg((to_jsonb(p) - 'bucket') || jsonb_build_object(
        'symbol', COALESCE(NULLIF(btrim(p.symbol), ''), NULLIF(btrim(m.payload->>'symbol'), '')),
        'name', COALESCE(NULLIF(btrim(p.name), ''), NULLIF(btrim(m.payload->>'name'), '')),
        'cached_image_url', m.payload->>'imageUrl'
      ) ORDER BY ${sorting}) FROM (
        SELECT * FROM selected ORDER BY ${sorting} LIMIT ${limit} OFFSET ${offset}
      ) p LEFT JOIN market_cache m ON m.cache_key = 'dex:' || p.mint) AS trades
  `))[0]!;
  const summary = asJson<ProStatsSummary>(row.summary)!;
  return {
    rules: { minConfidence: PRO_MIN_CONFIDENCE, threshold: "first_observed_boundary", takeProfitMultiple: PRO_TAKE_PROFIT_MULTIPLE, stopMultiple: PRO_STOP_MULTIPLE,
      returnBasis: "observed_market_cap", tokenAgeBasis: "pair_created_at_or_first_seen_at", timeZone: "Asia/Kolkata" },
    lastSweepAt: row.last_sweep_at, group, summary, groups: asJson<(ProStatsSummary & { bucket: string })[]>(row.groups) ?? [],
    trades: (asJson<(ProStatsTrade & { cached_image_url: string | null })[]>(row.trades) ?? [])
      .map(({ cached_image_url, ...trade }) => ({
        ...trade,
        name: blankToNull(trade.name), symbol: blankToNull(trade.symbol),
        image_url: httpsUrl(trade.image_url) ?? httpsUrl(cached_image_url),
      })),
    nextOffset: Number(summary.alerts) > offset + limit ? offset + limit : null,
  };
}
