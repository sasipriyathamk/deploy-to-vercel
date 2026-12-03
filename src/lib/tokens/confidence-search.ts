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

const SORTS = {
  recent: sql`matched.at DESC NULLS LAST`,
  confidence: sql`matched.confidence DESC NULLS LAST`,
  mcap: sql`matched.mcap_usd DESC NULLS LAST`,
  lowest: sql`matched.confidence ASC NULLS LAST`,
};
export const CONFIDENCE_PAGE_SIZE = 40;
export const SORT_OPTIONS = [
  ["recent", "Most recent observation"], ["confidence", "Highest confidence"],
  ["lowest", "Lowest confidence"], ["mcap", "Highest observed market cap"],
] as const;

type SearchParams = Record<string, string | string[] | undefined>;
export type ConfidenceSearch = {
  confidence: string[];
  caps: string[];
  minConfidence?: number;
  maxConfidence?: number;
  minCap?: number;
  maxCap?: number;
  query: string;
  sort: keyof typeof SORTS;
  page: number;
};

export function parseConfidenceSearch(params: SearchParams): ConfidenceSearch {
  const scalar = (key: string) => [params[key]].flat()[0]?.trim() ?? "";
  const selected = (key: string, ranges: readonly Range[]) =>
    ranges.filter((r) => [params[key]].flat().includes(r.id)).map((r) => r.id);
  const number = (key: string, max: number) => {
    const value = scalar(key);
    const n = Number(value);
    return value && Number.isFinite(n) && n >= 0 && n <= max ? n : undefined;
  };
  const sort = SORT_OPTIONS.find(([id]) => id === scalar("sort"))?.[0] ?? "recent";
  return {
    confidence: selected("confidence", CONFIDENCE_RANGES),
    caps: selected("cap", MARKET_CAP_RANGES),
    minConfidence: number("minConfidence", 100),
    maxConfidence: number("maxConfidence", 100),
    minCap: number("minCap", Number.MAX_SAFE_INTEGER),
    maxCap: number("maxCap", Number.MAX_SAFE_INTEGER),
    query: scalar("q").slice(0, 96),
    sort,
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

export async function searchConfidence(db: AppDb, search: ConfidenceSearch) {
  const order = SORTS[search.sort];
  const confidence = filterRanges(sql`v.confidence`, CONFIDENCE_RANGES, search.confidence, search.minConfidence, search.maxConfidence);
  const cap = filterRanges(sql`v.mcap_usd`, MARKET_CAP_RANGES, search.caps, search.minCap, search.maxCap);
  const offset = (search.page - 1) * CONFIDENCE_PAGE_SIZE;
  const needle = search.query.toLowerCase();
  const [response] = asRows<{ total: unknown; page_rows: Array<Record<string, unknown>> }>(await db.execute(sql`
    WITH logged AS (
      SELECT mint, observed_at AS at, confidence, mcap_usd, 'Score history'::text AS source, 5 AS priority, id AS event_id
      FROM token_score_history WHERE confidence IS NOT NULL
      UNION ALL
      SELECT mint, observed_at, confidence, mcap_usd, 'Published confidence', 1, 0::bigint FROM confidence_entries
      UNION ALL
      SELECT mint, locked_at, entry_confidence, entry_mcap_usd, 'Conf80 lock', 2, 0::bigint FROM conf80_locks
      UNION ALL
      SELECT mint, entry_at, (snapshot->>'conf')::int, entry_mcap_usd, 'Intel entry', 3, 0::bigint
      FROM intel_entries WHERE NOT approx AND COALESCE(snapshot->>'conf', '') ~ '^[0-9]{1,3}$'
      UNION ALL
      SELECT mint, created_at, (keel_state->>'confidence')::int,
        CASE WHEN jsonb_typeof(keel_state->'mcap_usd') = 'number' THEN (keel_state->>'mcap_usd')::float8 END,
        'Keel data capture', 4, id
      FROM capture_snapshots WHERE COALESCE(keel_state->>'confidence', '') ~ '^[0-9]{1,3}$'
      UNION ALL
      SELECT l.mint, (event->>'at')::timestamptz, (event->>'confidence')::int,
        CASE WHEN jsonb_typeof(event->'mcapUsd') = 'number' THEN (event->>'mcapUsd')::float8 END,
        'Lifecycle milestone', 6, ordinal
      FROM token_lifecycle l
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(l.memory->'milestones') = 'array' THEN l.memory->'milestones' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS events(event, ordinal)
      WHERE COALESCE(event->>'confidence', '') ~ '^[0-9]{1,3}$' AND event->>'at' IS NOT NULL
    ), observations AS (
      SELECT * FROM logged
      UNION ALL
      SELECT t.mint, t.last_checked_at, t.confidence, t.last_mcap_usd, 'Latest available', 7, 0::bigint
      FROM tokens t WHERE NOT EXISTS (SELECT 1 FROM logged l WHERE l.mint = t.mint)
    ), matched AS (
      SELECT DISTINCT ON (v.mint) v.mint, v.at, v.confidence, v.mcap_usd, v.source,
        t.symbol, t.name, t.confidence AS latest_confidence, t.last_mcap_usd AS latest_mcap
      FROM observations v
      JOIN tokens t ON t.mint = v.mint
      WHERE ${confidence} AND ${cap}
        AND (${needle} = '' OR strpos(lower(v.mint), ${needle}) > 0
          OR strpos(lower(t.symbol), ${needle}) > 0 OR strpos(lower(t.name), ${needle}) > 0)
      ORDER BY v.mint, v.at DESC NULLS LAST, v.priority, v.event_id DESC
    ), page AS (
      SELECT matched.* FROM matched ORDER BY ${order}, matched.mint
      LIMIT ${CONFIDENCE_PAGE_SIZE} OFFSET ${offset}
    )
    SELECT (SELECT count(*) FROM matched) AS total,
      COALESCE((SELECT jsonb_agg(to_jsonb(matched) ORDER BY ${order}, matched.mint) FROM page matched), '[]'::jsonb) AS page_rows
  `));

  return {
    total: asNumber(response?.total) ?? 0,
    rows: (response?.page_rows ?? []).map((r) => ({
      mint: String(r.mint),
      symbol: typeof r.symbol === "string" ? r.symbol : null,
      name: typeof r.name === "string" ? r.name : null,
      source: String(r.source),
      at: asDate(r.at)?.toISOString() ?? null,
      confidence: asNumber(r.confidence),
      mcap: asNumber(r.mcap_usd),
      latestConfidence: asNumber(r.latest_confidence),
      latestMcap: asNumber(r.latest_mcap),
    })),
  };
}
