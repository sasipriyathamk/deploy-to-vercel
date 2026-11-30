/** Read/write token_socials. Display only — never imported by conf, lock, Intel gates or Keelo. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asBoolean, asDate, asJson, asRows } from "@/lib/db/rows";
import {
  PAYER_NOTE,
  istStamp,
  twitterHandle,
  twitterUrl,
  type DexBoost,
  type DexOrder,
  type SocialLinks,
  type SocialSources,
} from "@/lib/socials/parse";

export type TokenSocialRow = SocialLinks & {
  mint: string;
  dexPaid: boolean;
  cto: boolean;
  ctoAt: number | null;
  ctoAtIst: string | null;
  orders: DexOrder[];
  boosts: DexBoost[];
  sources: SocialSources;
  description: string | null;
  fetchedAt: number | null;
  updatedAt: number | null;
  payerNote: string;
};

export type SocialPatch = Partial<SocialLinks> & {
  mint: string;
  dexPaid?: boolean;
  cto?: boolean;
  ctoAt?: number | null;
  orders?: DexOrder[];
  boosts?: DexBoost[];
  sources?: SocialSources;
  description?: string | null;
  /** Set when /orders/v1 was fetched, so the hourly cap can count it. */
  fetchedAt?: number | null;
};

function rowOf(r: Record<string, unknown>): TokenSocialRow {
  const ctoAt = asDate(r.cto_at)?.getTime() ?? null;
  const handle = typeof r.twitter_handle === "string" ? r.twitter_handle : twitterHandle(String(r.twitter_url ?? ""));
  return {
    mint: String(r.mint),
    dexPaid: asBoolean(r.dex_paid) ?? false,
    cto: asBoolean(r.cto) ?? false,
    ctoAt,
    ctoAtIst: istStamp(ctoAt),
    orders: asJson<DexOrder[]>(r.orders) ?? [],
    boosts: asJson<DexBoost[]>(r.boosts) ?? [],
    twitterHandle: handle,
    twitterUrl: typeof r.twitter_url === "string" ? r.twitter_url : twitterUrl(handle),
    telegram: typeof r.telegram === "string" ? r.telegram : null,
    website: typeof r.website === "string" ? r.website : null,
    sources: asJson<SocialSources>(r.sources) ?? {},
    description: typeof r.description === "string" ? r.description : null,
    fetchedAt: asDate(r.fetched_at)?.getTime() ?? null,
    updatedAt: asDate(r.updated_at)?.getTime() ?? null,
    payerNote: PAYER_NOTE,
  };
}

export async function loadSocials(db: AppDb, mints: string[]): Promise<Map<string, TokenSocialRow>> {
  const out = new Map<string, TokenSocialRow>();
  if (!mints.length) return out;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM token_socials WHERE mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`));
  for (const r of rows) out.set(String(r.mint), rowOf(r));
  return out;
}

export async function loadSocial(db: AppDb, mint: string): Promise<TokenSocialRow | null> {
  return (await loadSocials(db, [mint])).get(mint) ?? null;
}

/** Attach display-only paid/CTO/X fields onto Intel cards or wallet rows. */
export function applySocials<T extends { mint?: string; m?: string }>(rows: T[], map: Map<string, TokenSocialRow>): (T & { paid?: boolean; cto?: boolean; x?: string | null })[] {
  return rows.map((row) => {
    const s = map.get(row.mint ?? row.m ?? "");
    if (!s) return row;
    return { ...row, paid: s.dexPaid || undefined, cto: s.cto || undefined, x: s.twitterUrl };
  });
}

export async function attachSocials<T extends { mint?: string; m?: string }>(db: AppDb, rows: T[]): Promise<(T & { paid?: boolean; cto?: boolean; x?: string | null })[]> {
  const mints = [...new Set(rows.map((r) => r.mint ?? r.m).filter((m): m is string => Boolean(m)))];
  return applySocials(rows, await loadSocials(db, mints));
}

export async function upsertSocial(db: AppDb, patch: SocialPatch): Promise<void> {
  const existing = await loadSocial(db, patch.mint);
  const twitterHandleV = patch.twitterHandle ?? existing?.twitterHandle ?? null;
  const twitterUrlV = patch.twitterUrl ?? existing?.twitterUrl ?? twitterUrl(twitterHandleV);
  const telegram = patch.telegram ?? existing?.telegram ?? null;
  const website = patch.website ?? existing?.website ?? null;
  const dexPaid = patch.dexPaid ?? existing?.dexPaid ?? false;
  const cto = patch.cto ?? existing?.cto ?? false;
  const ctoAt = patch.ctoAt !== undefined ? patch.ctoAt : existing?.ctoAt ?? null;
  const orders = patch.orders ?? existing?.orders ?? [];
  const boosts = patch.boosts ?? existing?.boosts ?? [];
  const sources = { ...(existing?.sources ?? {}), ...(patch.sources ?? {}) };
  const description = patch.description ?? existing?.description ?? null;
  const fetchedAt = patch.fetchedAt !== undefined ? patch.fetchedAt : existing?.fetchedAt ?? null;
  const ctoIso = ctoAt != null ? new Date(ctoAt).toISOString() : null;
  const fetchedIso = fetchedAt != null ? new Date(fetchedAt).toISOString() : null;
  await db.execute(sql`INSERT INTO token_socials (
      mint, dex_paid, cto, cto_at, orders, boosts, twitter_handle, twitter_url, telegram, website, sources, description, fetched_at, updated_at
    ) VALUES (
      ${patch.mint}, ${dexPaid}, ${cto}, ${ctoIso}::timestamptz, ${JSON.stringify(orders)}::jsonb, ${JSON.stringify(boosts)}::jsonb,
      ${twitterHandleV}, ${twitterUrlV}, ${telegram}, ${website}, ${JSON.stringify(sources)}::jsonb, ${description}, ${fetchedIso}::timestamptz, now()
    )
    ON CONFLICT (mint) DO UPDATE SET
      dex_paid = EXCLUDED.dex_paid,
      cto = EXCLUDED.cto,
      cto_at = COALESCE(EXCLUDED.cto_at, token_socials.cto_at),
      orders = EXCLUDED.orders,
      boosts = EXCLUDED.boosts,
      twitter_handle = COALESCE(EXCLUDED.twitter_handle, token_socials.twitter_handle),
      twitter_url = COALESCE(EXCLUDED.twitter_url, token_socials.twitter_url),
      telegram = COALESCE(EXCLUDED.telegram, token_socials.telegram),
      website = COALESCE(EXCLUDED.website, token_socials.website),
      sources = token_socials.sources || EXCLUDED.sources,
      description = COALESCE(EXCLUDED.description, token_socials.description),
      fetched_at = COALESCE(EXCLUDED.fetched_at, token_socials.fetched_at),
      updated_at = now()`);
}

/** Tokens due for a per-mint /orders/v1 fetch: conf >= 60 or in Intel / lock / Keelo, first 24h plus a one-shot for older unread rows, stale after 1h. */
export async function dueMints(db: AppDb, limit: number): Promise<string[]> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    SELECT t.mint
    FROM tokens t
    LEFT JOIN token_socials s ON s.mint = t.mint
    LEFT JOIN intel_entries e ON e.mint = t.mint AND e.excluded_at IS NULL
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    LEFT JOIN keelo_positions k ON k.mint = t.mint
    WHERE (
      COALESCE(t.confidence, 0) >= 60
      OR e.mint IS NOT NULL
      OR c.mint IS NOT NULL
      OR k.mint IS NOT NULL
    )
    AND (
      t.first_seen_at >= now() - interval '24 hours'
      OR e.entry_at >= now() - interval '24 hours'
      OR c.locked_at >= now() - interval '24 hours'
      OR k.opened_at >= now() - interval '24 hours'
      OR s.mint IS NULL
    )
    AND (s.fetched_at IS NULL OR s.fetched_at <= now() - interval '1 hour')
    ORDER BY (s.fetched_at IS NULL) DESC,
      (k.mint IS NOT NULL) DESC,
      (e.mint IS NOT NULL) DESC,
      t.confidence DESC NULLS LAST
    LIMIT ${limit}`));
  return rows.map((r) => r.mint);
}

export async function ordersFetchedThisHour(db: AppDb): Promise<number> {
  const rows = asRows<{ n: unknown }>(await db.execute(sql`SELECT count(*)::int AS n FROM token_socials WHERE fetched_at >= now() - interval '1 hour'`));
  return Number(rows[0]?.n ?? 0) || 0;
}
