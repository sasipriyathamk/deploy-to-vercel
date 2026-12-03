import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
export type ChanakyaToken = {
  mint: string; name: string | null; symbol: string | null; image_url: string | null;
  source: string; confidence: number; qualified_at: string; quote_at: string | null;
  entry_price: number | null; entry_mcap: number | null; last_price: number | null;
  last_mcap: number | null; gain: number | null; peak: number | null;
  drawdown: number | null; basis: string | null; observed_at: string | null;
};

const sorts = {
  token: sql`lower(coalesce(symbol, name, mint))`,
  confidence: sql`confidence`, entry: sql`entry_mcap`, entryPrice: sql`entry_price`, price: sql`last_price`,
  marketCap: sql`last_mcap`, gain: sql`gain`, peak: sql`peak`,
  drawdown: sql`drawdown`, time: sql`qualified_at`,
};

const quote = (key: "priceUsd" | "mcapUsd") => sql`
  CASE WHEN jsonb_typeof(market -> ${key}::text) = 'number'
    THEN nullif(greatest((market ->> ${key}::text)::float8, 0), 0) END
`;

function marketSamples(filter = sql``) {
  return sql`
    WITH tracked AS (SELECT mint, qualified_at FROM chanakya_entries ${filter})
    SELECT e.mint, 'check:' || c.id AS id, c.checked_at, 3 AS priority,
      coalesce(c.payload->'snap', c.payload) AS market
    FROM tracked e JOIN token_checks c ON c.mint = e.mint AND c.checked_at >= e.qualified_at
    WHERE coalesce(c.payload->'snap', c.payload) ?| array['priceUsd', 'mcapUsd']
    UNION ALL
    SELECT e.mint, 'score:' || h.id,
      h.observed_at, 1, jsonb_build_object('priceUsd', h.price_usd, 'mcapUsd', h.mcap_usd, 'source', 'Score history')
    FROM tracked e JOIN token_score_history h ON h.mint = e.mint AND h.observed_at >= e.qualified_at
    WHERE h.price_usd > 0 OR h.mcap_usd > 0
    UNION ALL
    SELECT q.mint, 'quote:' || q.source || q.observed_at::text, q.observed_at, 4,
      jsonb_build_object('priceUsd', q.price_usd, 'mcapUsd', q.mcap_usd, 'source', q.source)
    FROM tracked e JOIN chanakya_quotes q ON q.mint = e.mint
    UNION ALL
    SELECT t.mint, 'token:latest', greatest(t.price_at, t.last_checked_at), 2,
      jsonb_build_object('priceUsd', t.last_price_usd, 'mcapUsd', t.last_mcap_usd, 'source', 'Keel Tokens')
    FROM tracked e JOIN tokens t ON t.mint = e.mint
    WHERE greatest(t.price_at, t.last_checked_at) >= e.qualified_at
      AND (t.last_price_usd > 0 OR t.last_mcap_usd > 0)
      AND NOT EXISTS (SELECT 1 FROM chanakya_quotes q WHERE q.mint = t.mint
        AND q.observed_at = greatest(t.price_at, t.last_checked_at) AND q.source = 'Keel Tokens')
    UNION ALL
    SELECT l.mint, 'intel:latest', l.price_at, 2,
      jsonb_build_object('priceUsd', l.price_usd, 'mcapUsd', l.mcap_usd, 'source', 'Keel Intel live')
    FROM tracked e JOIN intel_live l ON l.mint = e.mint
    WHERE l.price_at >= e.qualified_at AND (l.price_usd > 0 OR l.mcap_usd > 0)
      AND NOT EXISTS (SELECT 1 FROM chanakya_quotes q WHERE q.mint = l.mint
        AND q.observed_at = l.price_at AND q.source = 'Keel Intel live')
  `;
}

export async function readChanakya(db: AppDb, params: URLSearchParams, mint?: string) {
  const sortKey = params.get("sort") ?? "gain";
  const sort = Object.hasOwn(sorts, sortKey) ? sorts[sortKey as keyof typeof sorts] : sorts.gain;
  const direction = params.get("dir") === "asc" ? sql`ASC` : sql`DESC`;
  const requestedPage = Number(params.get("page") ?? 1);
  const page = Number.isSafeInteger(requestedPage) ? Math.min(Math.max(requestedPage, 1), 100000) : 1;
  const search = (params.get("q") ?? "").trim().toLowerCase().slice(0, 120);
  const thresholds = [2, 3, 5, 10, 50];
  const milestone = Number(params.get("milestone"));
  const filters: SQL[] = [];
  if (search) filters.push(sql`strpos(lower(concat_ws(' ', mint, name, symbol)), ${search}) > 0`);
  if (thresholds.includes(milestone)) filters.push(sql`peak >= ${milestone}`);
  const rangeColumns = {
    gain: sql`(gain - 1) * 100`, peak: sorts.peak, drawdown: sql`-drawdown * 100`,
    marketCap: sorts.marketCap, entry: sorts.entry, confidence: sorts.confidence,
  };
  for (const [key, column] of Object.entries(rangeColumns)) {
    for (const [bound, operator] of [["Min", sql`>=`], ["Max", sql`<=`]] as const) {
      const input = params.get(key + bound)?.trim();
      if (input && Number.isFinite(Number(input))) {
        filters.push(sql`${column} ${operator} ${Number(input)}`);
      }
    }
  }
  const where = filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql``;
  const order = sql`${sort} ${direction} NULLS LAST, mint ASC`;

  const samples = marketSamples(mint ? sql`WHERE mint = ${mint}` : undefined);
  const result = await db.execute(sql`
    WITH samples AS (${samples}), deduped AS (
      SELECT DISTINCT ON (mint, checked_at) * FROM samples
      ORDER BY mint, checked_at, priority DESC, id DESC
    ), quotes AS (
      SELECT *, ${quote("priceUsd")} AS price, ${quote("mcapUsd")} AS mcap FROM deduped
    ), readings AS (
      SELECT q.*, CASE WHEN e.price_usd > 0 THEN q.price / e.price_usd
        WHEN e.mcap_usd > 0 THEN q.mcap / e.mcap_usd END AS multiple
      FROM quotes q JOIN chanakya_entries e USING (mint)
    ), running_peaks AS (
      SELECT *, greatest(1, max(multiple) OVER (PARTITION BY mint ORDER BY checked_at, priority, id)) AS running_peak
      FROM readings
    ), performance AS (
      SELECT mint, max(multiple) AS peak_multiple, min(multiple / running_peak - 1) AS drawdown
      FROM running_peaks GROUP BY mint
    ), latest AS (
      SELECT DISTINCT ON (mint) mint, price, mcap, multiple, checked_at, market
      FROM readings ORDER BY mint, checked_at DESC, priority DESC, id DESC
    ), rows AS (
      SELECT e.mint, t.name, t.symbol, t.image_url, e.source, e.confidence, e.qualified_at,
        e.quote_at, e.price_usd AS entry_price, e.mcap_usd AS entry_mcap,
        l.price AS last_price, l.mcap AS last_mcap, l.multiple AS gain,
        coalesce(l.market->>'observedAt', l.checked_at::text) AS observed_at,
        CASE WHEN coalesce(e.price_usd, e.mcap_usd) IS NOT NULL THEN greatest(1, p.peak_multiple) END AS peak,
        p.drawdown,
        CASE WHEN e.price_usd IS NOT NULL THEN 'price' WHEN e.mcap_usd IS NOT NULL THEN 'market cap' END AS basis
      FROM chanakya_entries e LEFT JOIN tokens t USING (mint)
      LEFT JOIN latest l USING (mint) LEFT JOIN performance p USING (mint)
      ${mint ? sql`WHERE e.mint = ${mint}` : sql``}
    ), filtered AS (
      SELECT * FROM rows ${where}
    ), paged AS (
      SELECT *, row_number() OVER (ORDER BY ${order}) AS position
      FROM filtered ORDER BY ${order} LIMIT 25 OFFSET ${(page - 1) * 25}
    ), leaders AS (
      SELECT * FROM rows WHERE gain > 1 ORDER BY gain DESC, mint LIMIT 3
    )
    SELECT
      (SELECT count(*)::int FROM rows) AS total,
      (SELECT count(*)::int FROM filtered) AS matching,
      ARRAY[${sql.join(thresholds.map(level => sql`(SELECT count(*)::int FROM rows WHERE peak >= ${level})`), sql`, `)}] AS milestones,
      coalesce((SELECT jsonb_agg(to_jsonb(paged) - 'position' ORDER BY position) FROM paged), '[]'::jsonb) AS tokens,
      coalesce((SELECT jsonb_agg(to_jsonb(leaders) ORDER BY gain DESC, mint) FROM leaders), '[]'::jsonb) AS leaders
  `);
  const [summary] = asRows<{
    total: number;
    matching: number;
    milestones: number[];
    tokens: ChanakyaToken[];
    leaders: ChanakyaToken[];
  }>(result);
  return { ...summary, page, pageSize: 25 };
}

export async function readChanakyaSnapshots(db: AppDb, mint: string, before: string | null) {
  let cursor: SQL | undefined;
  if (before && before.length <= 240) {
    try {
      const [at, priority, id] = JSON.parse(before);
      if (typeof at === "string" && Number.isFinite(Date.parse(at)) &&
          Number.isInteger(priority) && typeof id === "string") {
        cursor = sql`WHERE (checked_at, priority, id) < (${at}::timestamptz, ${priority}::int, ${id}::text)`;
      }
    } catch {
      // Malformed cursors start at the latest snapshot.
    }
  }
  const result = await db.execute(sql`
    WITH samples AS (${marketSamples(sql`WHERE mint = ${mint}`)})
    SELECT id, checked_at, market->>'source' AS stage, market,
      json_build_array(checked_at, priority, id)::text AS cursor
    FROM samples ${cursor ?? sql``}
    ORDER BY checked_at DESC, priority DESC, id DESC LIMIT 51
  `);
  const rows = asRows<{ cursor: string; id: string }>(result);
  return {
    snapshots: rows.slice(0, 50).map(({ cursor: _cursor, ...snapshot }) => snapshot),
    nextBefore: rows.length > 50 ? rows[49].cursor : null,
  };
}
