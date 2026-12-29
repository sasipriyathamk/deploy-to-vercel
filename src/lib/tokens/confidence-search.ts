import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";

type Range = { id: string; label: string; min?: number; max?: number; exclusiveMax?: boolean };

export const CONFIDENCE_RANGES: readonly Range[] = [
  { id: "lt50", label: "Below 50", max: 50, exclusiveMax: true },
  { id: "lt80", label: "Below 80", max: 80, exclusiveMax: true },
  { id: "lt90", label: "Below 90", max: 90, exclusiveMax: true },
  { id: "lt95", label: "Below 95", max: 95, exclusiveMax: true },
  { id: "50-75", label: "50–75", min: 50, max: 75 },
  { id: "75-80", label: "75–80", min: 75, max: 80 },
  { id: "80-85", label: "80–85", min: 80, max: 85 },
  { id: "80-90", label: "80–90", min: 80, max: 90 },
  { id: "85-90", label: "85–90", min: 85, max: 90 },
  { id: "90-95", label: "90–95", min: 90, max: 95 },
  { id: "95-100", label: "95–100", min: 95, max: 100 },
];

export const MARKET_CAP_RANGES: readonly Range[] = [
  { id: "lt11k", label: "Below $11k", max: 11_000, exclusiveMax: true },
  { id: "11-50k", label: "$11k–$50k", min: 11_000, max: 50_000 },
  { id: "50-100k", label: "$50k–$100k", min: 50_000, max: 100_000 },
  { id: "100-500k", label: "$100k–$500k", min: 100_000, max: 500_000 },
  { id: "500k-1m", label: "$500k–$1M", min: 500_000, max: 1_000_000 },
  { id: "1m", label: "$1M+", min: 1_000_000 },
];

const SORT_COLUMNS = {
  recent: sql`matched.at`,
  confidence: sql`matched.confidence`,
  mcap: sql`matched.mcap_usd`,
  latestConfidence: sql`matched.latest_confidence`,
  latestMcap: sql`matched.latest_mcap`,
  gain: sql`matched.gain_pct`,
  peakGain: sql`matched.peak_gain_pct`,
  peakMcap: sql`matched.peak_mcap`,
  drawdown: sql`matched.drawdown_pct`,
};
export const CONFIDENCE_PAGE_SIZE = 25;
export const SORT_OPTIONS = [
  ["recent", "Observation time"], ["confidence", "Matched confidence"],
  ["mcap", "Matched market cap"], ["latestConfidence", "Latest confidence"],
  ["latestMcap", "Latest market cap"], ["gain", "Observed gain"],
  ["peakGain", "Peak gain"], ["peakMcap", "Peak market cap"], ["drawdown", "Drawdown"],
] as const;
type SearchParams = Record<string, string | string[] | undefined>;
export type ConfidenceSearch = {
  confidence: string[];
  caps: string[];
  minConfidence?: number;
  maxConfidence?: number;
  minCap?: number;
  maxCap?: number;
  minLatestCap?: number;
  maxLatestCap?: number;
  minGain?: number;
  maxGain?: number;
  minPeakGain?: number;
  maxPeakGain?: number;
  minDrawdown?: number;
  maxDrawdown?: number;
  query: string;
  sort: keyof typeof SORT_COLUMNS;
  direction: "asc" | "desc";
  page: number;
};

export function parseConfidenceSearch(params: SearchParams): ConfidenceSearch {
  const scalar = (key: string) => [params[key]].flat()[0]?.trim() ?? "";
  const selected = (key: string, ranges: readonly Range[]) =>
    ranges.filter((r) => [params[key]].flat().includes(r.id)).map((r) => r.id);
  const number = (key: string, max: number, min = 0) => {
    const value = scalar(key);
    const n = Number(value);
    return value && Number.isFinite(n) && n >= min && n <= max ? n : undefined;
  };
  const sort = SORT_OPTIONS.find(([id]) => id === scalar("sort"))?.[0] ?? (scalar("sort") === "lowest" ? "confidence" : "recent");
  return {
    confidence: selected("confidence", CONFIDENCE_RANGES),
    caps: selected("cap", MARKET_CAP_RANGES),
    minConfidence: number("minConfidence", 100),
    maxConfidence: number("maxConfidence", 100),
    minCap: number("minCap", Number.MAX_SAFE_INTEGER),
    maxCap: number("maxCap", Number.MAX_SAFE_INTEGER),
    minLatestCap: number("minLatestCap", Number.MAX_SAFE_INTEGER),
    maxLatestCap: number("maxLatestCap", Number.MAX_SAFE_INTEGER),
    minGain: number("minGain", Number.MAX_SAFE_INTEGER, -100),
    maxGain: number("maxGain", Number.MAX_SAFE_INTEGER, -100),
    minPeakGain: number("minPeakGain", Number.MAX_SAFE_INTEGER),
    maxPeakGain: number("maxPeakGain", Number.MAX_SAFE_INTEGER),
    minDrawdown: number("minDrawdown", 100),
    maxDrawdown: number("maxDrawdown", 100),
    query: scalar("q").slice(0, 96),
    sort,
    direction: scalar("dir") === "asc" || scalar("sort") === "lowest" ? "asc" : "desc",
    page: Math.max(1, Math.floor(number("page", 1_000_000) ?? 1)),
  };
}

function filterRanges(column: SQL, ranges: readonly Range[], selected: string[], min?: number, max?: number) {
  const restrict = (r: Pick<Range, "min" | "max" | "exclusiveMax">) => sql`(
    ${r.min == null ? sql`TRUE` : sql`${column} >= ${r.min}`}
    AND ${r.max == null ? sql`TRUE` : r.exclusiveMax ? sql`${column} < ${r.max}` : sql`${column} <= ${r.max}`}
  )`;
  const bands = ranges.filter((r) => selected.includes(r.id)).map(restrict);
  return sql`(${bands.length ? sql`(${sql.join(bands, sql` OR ` )})` : sql`TRUE`} AND ${restrict({ min, max })})`;
}

// Numeric performance uses the matched market cap as its entry, with observations at or after it.
function performanceCtes(input: "candidates" | "page") {
  // The normal browsing path scopes peak reads to one page. Performance filters need all matching
  // candidate observations, so use one reverse running maximum per mint rather than one history query per row.
  return sql`
    performance_mints AS (SELECT DISTINCT mint FROM ${sql.identifier(input)}),
    market_timeline AS (
      SELECT mint, at, mcap_usd, row_number() OVER () AS candidate_id
      FROM ${sql.identifier(input)}
      UNION ALL
      SELECT h.mint, h.observed_at, h.mcap_usd, NULL::bigint
      FROM token_score_history h JOIN performance_mints p USING (mint) WHERE h.mcap_usd > 0 AND h.confidence IS NULL
      UNION ALL
      SELECT l.mint, l.at, l.mcap_usd, NULL::bigint
      FROM logged l JOIN performance_mints p USING (mint) WHERE l.mcap_usd > 0
      UNION ALL
      SELECT t.mint, t.ath_at, t.ath_mcap_usd, NULL::bigint
      FROM eligible t JOIN performance_mints p USING (mint) WHERE t.ath_at IS NOT NULL AND t.ath_mcap_usd > 0
      UNION ALL
      SELECT c.mint, c.peak_at, c.peak_mcap_usd, NULL::bigint
      FROM conf80_locks c JOIN performance_mints p USING (mint) WHERE c.peak_at IS NOT NULL AND c.peak_mcap_usd > 0
      UNION ALL
      SELECT i.mint, i.peak_at, i.peak_mcap_usd, NULL::bigint
      FROM intel_live i JOIN performance_mints p USING (mint) WHERE i.peak_at IS NOT NULL AND i.peak_mcap_usd > 0
      UNION ALL
      SELECT t.mint, COALESCE(t.price_at, t.last_checked_at), t.last_mcap_usd, NULL::bigint
      FROM eligible t JOIN performance_mints p USING (mint)
      WHERE COALESCE(t.price_at, t.last_checked_at) IS NOT NULL AND t.last_mcap_usd > 0
    ), timeline_peaks AS (
      SELECT mint, at, candidate_id,
        max(mcap_usd) OVER (PARTITION BY mint ORDER BY at DESC NULLS LAST RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS peak_mcap
      FROM market_timeline
    ), peaks AS (
      SELECT mint, at, max(peak_mcap) AS peak_mcap FROM timeline_peaks
      WHERE candidate_id IS NOT NULL AND at IS NOT NULL GROUP BY mint, at
    ), measured AS (
      SELECT v.*, p.peak_mcap,
        CASE WHEN v.mcap_usd > 0 AND v.latest_mcap >= 0 AND v.latest_at >= v.at
          THEN ((v.latest_mcap / v.mcap_usd) - 1) * 100 END AS gain_pct,
        CASE WHEN v.mcap_usd > 0 AND p.peak_mcap IS NOT NULL
          THEN ((p.peak_mcap / v.mcap_usd) - 1) * 100 END AS peak_gain_pct,
        CASE WHEN p.peak_mcap > 0 AND v.latest_mcap >= 0 AND v.latest_at >= v.at
          THEN GREATEST(0, (1 - v.latest_mcap / p.peak_mcap) * 100) END AS drawdown_pct
      FROM ${sql.identifier(input)} v LEFT JOIN peaks p ON p.mint = v.mint AND p.at = v.at
    )`;
}

export async function searchConfidence(db: AppDb, search: ConfidenceSearch) {
  const order = sql`${SORT_COLUMNS[search.sort]} ${search.direction === "asc" ? sql`ASC` : sql`DESC`} NULLS LAST`;
  const confidence = filterRanges(sql`v.confidence`, CONFIDENCE_RANGES, search.confidence, search.minConfidence, search.maxConfidence);
  const cap = filterRanges(sql`v.mcap_usd`, MARKET_CAP_RANGES, search.caps, search.minCap, search.maxCap);
  const ranges = [
    [sql`v.gain_pct`, search.minGain, search.maxGain],
    [sql`v.peak_gain_pct`, search.minPeakGain, search.maxPeakGain],
    [sql`v.drawdown_pct`, search.minDrawdown, search.maxDrawdown],
  ] as const;
  const measureBeforePagination = ranges.some(([, min, max]) => min != null || max != null)
    || ["gain", "peakGain", "peakMcap", "drawdown"].includes(search.sort);
  const performanceFilter = sql.join(ranges.map(([col, min, max]) => filterRanges(col, [], [], min, max)), sql` AND `);
  const latestCap = filterRanges(sql`last_mcap_usd`, [], [], search.minLatestCap, search.maxLatestCap);
  const offset = (search.page - 1) * CONFIDENCE_PAGE_SIZE;
  const needle = search.query.toLowerCase();
  const [response] = asRows<{ total: unknown; page_rows: Array<Record<string, unknown>> }>(await db.execute(sql`
    WITH eligible AS (
      SELECT mint, symbol, name, image_url, confidence, last_checked_at, last_mcap_usd, price_at, ath_at, ath_mcap_usd
      FROM tokens WHERE ${latestCap} AND (
        ${needle} = '' OR strpos(lower(mint), ${needle}) > 0
        OR strpos(lower(symbol), ${needle}) > 0 OR strpos(lower(name), ${needle}) > 0
      )
    ), logged AS (
      SELECT mint, observed_at AS at, confidence, mcap_usd, 'Score history'::text AS source, 5 AS priority, id AS event_id
      FROM token_score_history WHERE confidence IS NOT NULL AND mint IN (SELECT mint FROM eligible)
      UNION ALL
      SELECT mint, observed_at, confidence, mcap_usd, 'Published confidence', 1, 0::bigint FROM confidence_entries WHERE mint IN (SELECT mint FROM eligible)
      UNION ALL
      SELECT mint, locked_at, entry_confidence, entry_mcap_usd, 'Conf80 lock', 2, 0::bigint FROM conf80_locks WHERE mint IN (SELECT mint FROM eligible)
      UNION ALL
      SELECT mint, entry_at, (snapshot->>'conf')::int, entry_mcap_usd, 'Intel entry', 3, 0::bigint
      FROM intel_entries WHERE mint IN (SELECT mint FROM eligible) AND NOT approx AND COALESCE(snapshot->>'conf', '') ~ '^[0-9]{1,3}$'
      UNION ALL
      SELECT mint, created_at, (keel_state->>'confidence')::int,
        CASE WHEN jsonb_typeof(keel_state->'mcap_usd') = 'number' THEN (keel_state->>'mcap_usd')::float8 END,
        'Keel data capture', 4, id
      FROM capture_snapshots WHERE mint IN (SELECT mint FROM eligible) AND COALESCE(keel_state->>'confidence', '') ~ '^[0-9]{1,3}$'
      UNION ALL
      SELECT l.mint, (event->>'at')::timestamptz, (event->>'confidence')::int,
        CASE WHEN jsonb_typeof(event->'mcapUsd') = 'number' THEN (event->>'mcapUsd')::float8 END,
        'Lifecycle milestone', 6, ordinal
      FROM token_lifecycle l
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.memory->'milestones') = 'array' THEN l.memory->'milestones' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS events(event, ordinal)
      WHERE l.mint IN (SELECT mint FROM eligible) AND COALESCE(event->>'confidence', '') ~ '^[0-9]{1,3}$' AND event->>'at' IS NOT NULL
    ), observations AS (
      SELECT * FROM logged
      UNION ALL
      SELECT t.mint, COALESCE(t.price_at, t.last_checked_at), t.confidence, t.last_mcap_usd, 'Latest available', 7, 0::bigint
      FROM eligible t WHERE NOT EXISTS (SELECT 1 FROM logged l WHERE l.mint = t.mint)
    ), candidates AS (
      SELECT v.*, t.symbol, t.name, t.image_url, t.confidence AS latest_confidence, t.last_mcap_usd AS latest_mcap,
        COALESCE(t.price_at, t.last_checked_at) AS latest_at
      FROM observations v JOIN eligible t ON t.mint = v.mint
      WHERE ${confidence} AND ${cap}
    ), ${measureBeforePagination ? sql`${performanceCtes("candidates")},` : sql``}
    matched AS (
      SELECT DISTINCT ON (v.mint) v.*
      FROM ${sql.identifier(measureBeforePagination ? "measured" : "candidates")} v
      ${measureBeforePagination ? sql`WHERE ${performanceFilter}` : sql``}
      ORDER BY v.mint, v.at DESC NULLS LAST, v.priority, v.event_id DESC
    ), page AS (
      SELECT matched.* FROM matched ORDER BY ${order}, matched.mint
      LIMIT ${CONFIDENCE_PAGE_SIZE} OFFSET ${offset}
    ) ${measureBeforePagination ? sql`` : sql`, ${performanceCtes("page")}`}
    SELECT (SELECT count(*) FROM matched) AS total,
      COALESCE((SELECT jsonb_agg(to_jsonb(matched) ORDER BY ${order}, matched.mint)
        FROM ${sql.identifier(measureBeforePagination ? "page" : "measured")} matched), '[]'::jsonb) AS page_rows
  `));

  return {
    total: asNumber(response?.total) ?? 0,
    rows: (response?.page_rows ?? []).map((r) => ({
      mint: String(r.mint),
      symbol: typeof r.symbol === "string" ? r.symbol : null,
      name: typeof r.name === "string" ? r.name : null,
      source: String(r.source),
      imageUrl: typeof r.image_url === "string" && /^https:\/\//i.test(r.image_url) ? r.image_url : null,
      gain: asNumber(r.gain_pct),
      peakGain: asNumber(r.peak_gain_pct),
      drawdown: asNumber(r.drawdown_pct),
      peakMcap: asNumber(r.peak_mcap),
      at: asDate(r.at)?.toISOString() ?? null,
      confidence: asNumber(r.confidence),
      mcap: asNumber(r.mcap_usd),
      latestConfidence: asNumber(r.latest_confidence),
      latestMcap: asNumber(r.latest_mcap),
    })),
  };
}
