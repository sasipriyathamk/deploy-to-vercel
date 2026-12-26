import { activeHolders } from "@/lib/ui/ownership-sql";
import { sql, type SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows, asJson } from "@/lib/db/rows";
import { likeContains } from "@/lib/logic/address";

export const PAGE_SIZE = 40;
export const COLUMNS = {
  name: "Token", status: "Status", confidence: "Confidence", lock_conf: "Lock confidence",
  price: "Price USD", market_cap: "Market cap", entry_mc: "Entry MC", gain: "Gain %", peak: "Peak gain %",
  drawdown: "Drawdown %", liquidity: "Liquidity", volume: "24h volume", holders: "Holders", latest_at: "Quote time",
} as const;

export type Column = keyof typeof COLUMNS;
export type Params = Record<string, string | string[] | undefined>;
export const first = (value: Params[string]) => Array.isArray(value) ? value[0] : value;
const values = (value: Params[string]) => Array.isArray(value) ? value : value ? [value] : [];
export function pageOf(value: Params[string]) {
  const n = Number(first(value));
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1_000_000) : 1;
}
const NUMERIC = ["confidence", "lock_conf", "price", "market_cap", "entry_mc", "gain", "peak", "drawdown", "liquidity", "volume", "holders"] as const;
export type Numeric = typeof NUMERIC[number];
export const NUMERIC_FIELDS = NUMERIC;
const SQL_COLUMNS = {
  name: sql`lower(coalesce(name, symbol, mint))`, status: sql`status`,
  confidence: sql`confidence`, lock_conf: sql`lock_conf`, price: sql`price`, market_cap: sql`market_cap`, entry_mc: sql`entry_mc`,
  gain: sql`gain`, peak: sql`peak`, drawdown: sql`drawdown`, liquidity: sql`liquidity`,
  volume: sql`volume`, holders: sql`holders`, latest_at: sql`latest_at`,
};

export function criteria(params: Params) {
  const search = (first(params.q) ?? "").trim().slice(0, 150);
  const statuses = [...new Set(values(params.status).filter((v) => v.length <= 40))].slice(0, 25);
  const sorts = new Map<Column, "asc" | "desc">();
  for (const sort of values(params.sort).slice(0, 4)) {
    const [key, direction, extra] = sort.split(":");
    if (!key || extra !== undefined || !Object.hasOwn(SQL_COLUMNS, key) || (direction !== "asc" && direction !== "desc")) continue;
    if (!sorts.has(key as Column)) sorts.set(key as Column, direction);
  }
  if (!sorts.size) sorts.set("latest_at", "desc");
  const bounds: { key: Numeric; direction: "min" | "max"; value: number }[] = [];
  for (const key of NUMERIC) for (const direction of ["min", "max"] as const) {
    const raw = first(params[`${key}_${direction}`])?.trim();
    const value = Number(raw);
    if (raw && Number.isFinite(value)) bounds.push({ key, direction, value });
  }
  return { search, statuses, sorts: [...sorts], bounds, requestedPage: pageOf(params.page) };
}

export type TokenRow = {
  mint: string; symbol: string | null; name: string | null; image_url: string | null;
  status: string; confidence: number | null; lock_conf: number | null; market_cap: number | null;
  price: number | null; entry_mc: number | null; gain: number | null; peak: number | null;
  drawdown: number | null; liquidity: number | null; volume: number | null; holders: number | null;
  latest_at: string | null;
};

const tokenRows = sql`
  SELECT t.mint, t.symbol, t.name, t.image_url, t.status, t.confidence, c.entry_confidence AS lock_conf,
    m.mc AS market_cap, m.price AS price,
    b.entry_mc, COALESCE(l.liq_usd, t.last_liq_usd) AS liquidity,
    t.last_vol_h24 AS volume, ${activeHolders} AS holders,
    m.at AS latest_at,
    (m.mc / b.entry_mc - 1) * 100 AS gain,
    (p.peak_mc / b.entry_mc - 1) * 100 AS peak,
    CASE WHEN p.peak_mc > 0 THEN (m.mc / p.peak_mc - 1) * 100 END AS drawdown
  FROM tokens t
  LEFT JOIN conf80_locks c ON c.mint = t.mint
  LEFT JOIN intel_entries e ON e.mint = t.mint
  LEFT JOIN intel_live l ON l.mint = t.mint
  LEFT JOIN LATERAL (
    SELECT mc, price, at FROM (VALUES (t.last_mcap_usd, t.last_price_usd, t.price_at, 1),
      (l.mcap_usd, l.price_usd, l.price_at, 2), (c.cur_mcap_usd, c.cur_price_usd, NULL::timestamptz, 3)) as v(mc, price, at, priority)
    WHERE mc > 0 ORDER BY at DESC NULLS LAST, priority LIMIT 1
  ) m ON true
  CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(GREATEST(c.entry_mcap_usd, 0), 0),
    NULLIF(GREATEST(e.entry_mcap_usd, 0), 0), NULLIF(GREATEST(t.entry_mcap_usd, 0), 0),
    NULLIF(GREATEST(t.first_seen_mcap_usd, 0), 0)) entry_mc) b
  CROSS JOIN LATERAL (SELECT GREATEST(m.mc,
    CASE WHEN c.entry_mcap_usd > 0 THEN GREATEST(c.peak_mcap_usd, CASE WHEN c.hit_2x_at IS NOT NULL THEN c.entry_mcap_usd * 2 END)
      WHEN e.entry_mcap_usd > 0 THEN l.peak_mcap_usd ELSE t.ath_mcap_usd END) peak_mc) p
`;

export async function directory(db: AppDb, filters: ReturnType<typeof criteria>) {
  const search = likeContains(filters.search);
  const conditions: SQL[] = [];
  if (filters.search) conditions.push(sql`(mint ILIKE ${search} OR name ILIKE ${search} OR symbol ILIKE ${search})`);
  if (filters.statuses.length) conditions.push(sql`status IN (${sql.join(filters.statuses.map((s) => sql`${s}`), sql`, `)})`);
  for (const { key, direction, value } of filters.bounds) {
    conditions.push(sql`${SQL_COLUMNS[key]} ${direction === "min" ? sql`>=` : sql`<=`} ${value}`);
  }
  const order = sql.join([...filters.sorts.map(([key, direction]) =>
    sql`${SQL_COLUMNS[key]} ${direction === "asc" ? sql`ASC` : sql`DESC`} NULLS LAST`), sql`mint ASC`], sql`, `);
  const query = await db.execute(sql`
    WITH matching AS (SELECT * FROM (${tokenRows}) AS tokens_with_metrics ${conditions.length ? sql`WHERE ${sql.join(conditions.map((c) => sql`(${c})`), sql` AND `)}` : sql``}),
    count AS (SELECT count(*)::int AS total FROM matching),
    bounds AS (SELECT total, LEAST(${filters.requestedPage}, GREATEST(1, (total + ${PAGE_SIZE - 1}) / ${PAGE_SIZE}))::int AS page FROM count)
    SELECT total, page, (
      SELECT jsonb_agg(to_jsonb(s.*) ORDER BY ${order})
      FROM (SELECT * FROM matching ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ((bounds.page - 1) * ${PAGE_SIZE})) s
    ) AS items, (SELECT jsonb_agg(status ORDER BY status) FROM (SELECT DISTINCT status FROM tokens) s) AS statuses
    FROM bounds
  `);
  const row = asRows<{ total: number; page: number; items: unknown; statuses: unknown }>(query)[0]!;
  return { total: row.total, page: row.page, items: asJson<TokenRow[]>(row.items) ?? [], statuses: asJson<string[]>(row.statuses) ?? [] };
}

export async function tokenSummary(db: AppDb, mint: string) {
  const [token, summary] = await Promise.all([
    db.execute(sql`SELECT to_jsonb(t) AS row FROM tokens t WHERE t.mint = ${mint}`),
    db.execute(sql`${tokenRows} WHERE t.mint = ${mint}`),
  ]);
  return { token: asJson<Record<string, unknown>>(asRows<{ row: unknown }>(token)[0]?.row), summary: asRows<TokenRow>(summary)[0] };
}

export const SECTIONS = {
  captures: { label: "Capture snapshots", from: sql`capture_snapshots`, sort: sql`created_at DESC, id DESC` },
  "capture-sources": { label: "Capture sources", from: sql`capture_sources`, sort: sql`fetched_at DESC, id DESC`, bySnapshot: true },
  "helius-trace": { label: "Helius trace", from: sql`capture_once`, sort: sql`mint` },
  scores: { label: "Score history", from: sql`token_score_history`, sort: sql`observed_at DESC, id DESC` },
  checks: { label: "Market checks", from: sql`token_checks`, sort: sql`checked_at DESC, id DESC` },
  locks: { label: "Confidence lock", from: sql`conf80_locks`, sort: sql`locked_at DESC` },
  intel: { label: "Intel entry", from: sql`intel_entries`, sort: sql`entry_at DESC` },
  "intel-live": { label: "Intel live", from: sql`intel_live`, sort: sql`updated_at DESC` },
  "intel-events": { label: "Intel events", from: sql`intel_events`, sort: sql`at DESC, count DESC` },
  lifecycle: { label: "Lifecycle", from: sql`token_lifecycle`, sort: sql`mint` },
  fomo: { label: "Fomo snapshots", from: sql`fomo_lock_snapshots`, sort: sql`captured_at DESC, id DESC` },
  story: { label: "Token stories", from: sql`token_ai_story`, sort: sql`created_at DESC, id DESC` },
  verdicts: { label: "Token verdicts", from: sql`token_ai_verdict`, sort: sql`created_at DESC, id DESC` },
  socials: { label: "Social links", from: sql`token_socials`, sort: sql`mint` },
  "public-mentions": { label: "Public mentions", from: sql`token_public_mentions`, sort: sql`mint` },
  "social-reports": { label: "Social research", from: sql`social_reports`, sort: sql`fetched_at DESC, id DESC` },
  sources: { label: "Discovery sources", from: sql`token_sources`, sort: sql`last_seen_at DESC, source` },
  reviews: { label: "Deepnets review", from: sql`keel_deepnets_reviews`, sort: sql`mint` },
  "followed-wallet-buys": { label: "Followed wallet buys", from: sql`wallet_follow_buys`, sort: sql`block_time DESC, signature`, buys: true },
  "wallet-buys": { label: "Wallet buys", from: sql`raw_events`, sort: sql`block_time DESC NULLS LAST, signature`, buys: true },
} as const;
export type Section = keyof typeof SECTIONS;
export const DETAIL_SIZE = 16;

export async function tokenSection(db: AppDb, mint: string, section: Section, page: number) {
  const config = SECTIONS[section];
  const match = "bySnapshot" in config
    ? sql`r.snapshot_id IN (SELECT id FROM capture_snapshots WHERE mint = ${mint})`
    : sql`mint = ${mint}`;
  const data = await db.execute(sql`SELECT to_jsonb(r) - 'raw_json' - 'raw' AS row
    FROM ${config.from} r WHERE ${match} ${"buys" in config ? sql`AND side = 'buy'` : sql``}
    ORDER BY ${config.sort} LIMIT ${DETAIL_SIZE + 1} OFFSET ${(page - 1) * DETAIL_SIZE}`);
  const rows = asRows<{ row: unknown }>(data);
  return { more: rows.length > DETAIL_SIZE, rows: rows.slice(0, DETAIL_SIZE).map(({ row }) => asJson<Record<string, unknown>>(row) ?? {}) };
}
