import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db/index";
import { asRows, asJson, asDate } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";

const addressSchema = z.string().trim().refine(isSolanaAddress);
const linkSchema = z.object({
  label: z.string().trim().min(1).max(100),
  url: z.string().url().max(500).refine((link) => {
    const url = new URL(link);
    return url.protocol === "https:" && !url.username && !url.password;
  }),
});
export const slugSchema = z.string().regex(/^[\w.:%~-]{1,150}$/);
const figureSchema = z.object({
  slug: slugSchema,
  name: z.string().trim().min(1).max(180),
  handle: z.string().trim().max(100).nullable(),
  socials: z.array(linkSchema).max(20),
  tokens: z.array(linkSchema).max(100),
  wallets: z.array(z.object({ address: addressSchema, label: z.string().trim().max(150).nullable() })).max(100),
});
export const figuresImportSchema = z.object({
  observedAt: z.string().datetime(),
  directoryCount: z.number().int().positive().max(5000),
  figures: z.array(figureSchema).min(1).max(500),
}).refine((batch) => new Set(batch.figures.map((figure) => figure.slug)).size === batch.figures.length);

type ImportBatch = z.infer<typeof figuresImportSchema>;
export type Figure = z.infer<typeof figureSchema>;
export type WalletTracking = { address: string; enabled: boolean; followEnabled: boolean; attributions: number };

export async function importFigures(db: AppDb, batch: ImportBatch) {
  return db.transaction(async (tx) => {
    const updated = asRows<{ slug: string }>(await tx.execute(sql`
      INSERT INTO public_figures (slug, name, handle, socials, tokens, observed_at)
      SELECT slug, name, handle, socials, tokens, ${batch.observedAt}::timestamptz
      FROM jsonb_to_recordset(${JSON.stringify(batch.figures)}::jsonb)
        AS figure(slug text, name text, handle text, socials jsonb, tokens jsonb)
      ORDER BY slug
      ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, handle = EXCLUDED.handle, socials = EXCLUDED.socials,
        tokens = EXCLUDED.tokens, observed_at = EXCLUDED.observed_at
      WHERE public_figures.observed_at <= EXCLUDED.observed_at
      RETURNING slug
    `));
    if (!updated.length) return { profiles: 0, walletsAdded: 0 };

    const slugs = sql.join(updated.map(({ slug }) => sql`${slug}`), sql`, `);
    const accepted = new Set(updated.map(({ slug }) => slug));
    const claims = batch.figures.filter(({ slug }) => accepted.has(slug)).flatMap((figure) =>
      figure.wallets.map(({ address, label }) => ({ slug: figure.slug, name: figure.name, address, label })),
    );
    await tx.execute(sql`DELETE FROM public_figure_wallets WHERE slug IN (${slugs})`);
    if (!claims.length) return { profiles: updated.length, walletsAdded: 0 };

    const rows = JSON.stringify(claims);
    await tx.execute(sql`
      INSERT INTO public_figure_wallets (slug, address, label)
      SELECT slug, address, label
      FROM jsonb_to_recordset(${rows}::jsonb) AS claim(slug text, address text, label text)
      ORDER BY slug, address
      ON CONFLICT (slug, address) DO NOTHING
    `);
    const added = asRows(await tx.execute(sql`
      INSERT INTO wallets (address, label, enabled)
      SELECT DISTINCT ON (address) address, name, false
      FROM jsonb_to_recordset(${rows}::jsonb) AS claim(slug text, address text, name text)
      ORDER BY address, slug
      ON CONFLICT (address) DO NOTHING RETURNING address
    `));
    return { profiles: updated.length, walletsAdded: added.length };
  });
}

export const trackingSchema = z.object({ address: addressSchema, enabled: z.boolean() });

export async function setFigureTracking(db: AppDb, input: z.infer<typeof trackingSchema>) {
  const { address, enabled } = input;
  await db.transaction(async (tx) => {
    const claims = asRows<{ name: string }>(await tx.execute(sql`
      SELECT f.name FROM public_figure_wallets fw JOIN public_figures f USING (slug)
      WHERE fw.address = ${address} ORDER BY f.slug LIMIT 2
    `));
    if (!claims.length) throw new HttpError(404, "This wallet has no Deepnets profile link.");
    if (enabled && claims.length > 1) throw new HttpError(409, "Deepnets links this wallet to multiple profiles. Tracking can be turned off here.");
    const label = claims[0]!.name;
    await tx.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES (${address}, ${label}, ${enabled})
      ON CONFLICT (address) DO UPDATE SET enabled = EXCLUDED.enabled`);
  });
  return { address, enabled };
}

export async function figureWalletLinks(db: AppDb) {
  const rows = asRows<{ address: string; slug: string; name: string; socials: unknown; enabled: boolean; follow_enabled: boolean }>(await db.execute(sql`
    SELECT a.address, a.slug, f.name, f.socials, COALESCE(w.enabled, false) AS enabled,
      COALESCE(wf.enabled, false) AS follow_enabled
    FROM public_figure_wallets a JOIN public_figures f USING (slug)
    LEFT JOIN wallets w USING (address) LEFT JOIN wallet_follow_wallets wf USING (address)
    ORDER BY f.name, f.slug
  `));
  return rows.map((row) => ({ ...row, socials: asJson<Figure["socials"]>(row.socials) ?? [] }));
}

export async function loadFigures(db: AppDb) {
  const rows = asRows<{ slug: string; name: string; handle: string | null; socials: unknown; tokens: unknown; observed_at: unknown; wallets: unknown }>(await db.execute(sql`
    SELECT f.*, COALESCE((SELECT jsonb_agg(jsonb_build_object('address', a.address, 'label', a.label) ORDER BY a.address)
      FROM public_figure_wallets a WHERE a.slug = f.slug), '[]'::jsonb) AS wallets
    FROM public_figures f ORDER BY lower(f.name), f.slug
  `));
  return rows.map((row): Figure & { observedAt: number | null } => ({
    slug: row.slug, name: row.name, handle: row.handle, observedAt: asDate(row.observed_at)?.getTime() ?? null,
    socials: asJson<Figure["socials"]>(row.socials) ?? [], tokens: asJson<Figure["tokens"]>(row.tokens) ?? [],
    wallets: asJson<Figure["wallets"]>(row.wallets) ?? [],
  }));
}

export type FigureCard = { slug: string; name: string; handle: string | null; image: string | null; source: string;
  socials: Figure["socials"]; wallets: { address: string; label: string | null; enabled: boolean }[] };
export const FIGURE_FILTERS = ["all", "on", "off"] as const;
export type FigureFilter = typeof FIGURE_FILTERS[number];

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => "\\" + c);

/** One page of figures (search by name, handle or wallet address) plus overall counts. */
export async function searchFigures(db: AppDb, opts: { q: string; filter: FigureFilter; limit: number; offset: number }) {
  const conds = [sql`TRUE`];
  if (opts.q) {
    const like = "%" + likeEscape(opts.q) + "%";
    conds.push(sql`(f.name ILIKE ${like} ESCAPE '\\' OR f.handle ILIKE ${like} ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM public_figure_wallets s WHERE s.slug = f.slug AND s.address ILIKE ${like} ESCAPE '\\'))`);
  }
  if (opts.filter === "on") conds.push(sql`EXISTS (SELECT 1 FROM public_figure_wallets s JOIN wallets w USING (address) WHERE s.slug = f.slug AND w.enabled)`);
  if (opts.filter === "off") conds.push(sql`EXISTS (SELECT 1 FROM public_figure_wallets s WHERE s.slug = f.slug)
    AND NOT EXISTS (SELECT 1 FROM public_figure_wallets s JOIN wallets w USING (address) WHERE s.slug = f.slug AND w.enabled)`);
  const where = sql.join(conds, sql` AND `);
  const [rows, counts, totals] = await Promise.all([
    db.execute(sql`
      SELECT f.slug, f.name, f.handle, f.image_url, f.source, f.socials,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('address', a.address, 'label', a.label, 'enabled', COALESCE(w.enabled, false)) ORDER BY a.address)
          FROM public_figure_wallets a LEFT JOIN wallets w ON w.address = a.address WHERE a.slug = f.slug), '[]'::jsonb) AS wallets
      FROM public_figures f WHERE ${where}
      ORDER BY lower(f.name), f.slug LIMIT ${opts.limit} OFFSET ${opts.offset}`),
    db.execute(sql`SELECT count(*)::int AS n FROM public_figures f WHERE ${where}`),
    db.execute(sql`SELECT (SELECT count(*)::int FROM public_figures) AS figures,
      count(*)::int AS wallets, count(*) FILTER (WHERE w.enabled)::int AS enabled
      FROM (SELECT DISTINCT address FROM public_figure_wallets) a LEFT JOIN wallets w USING (address)`),
  ]);
  const cards = asRows<{ slug: string; name: string; handle: string | null; image_url: string | null; source: string; socials: unknown; wallets: unknown }>(rows)
    .map((row): FigureCard => ({ slug: row.slug, name: row.name, handle: row.handle, image: row.image_url, source: row.source,
      socials: asJson<Figure["socials"]>(row.socials) ?? [], wallets: asJson<FigureCard["wallets"]>(row.wallets) ?? [] }));
  const total = asRows<{ figures: number; wallets: number; enabled: number }>(totals)[0] ?? { figures: 0, wallets: 0, enabled: 0 };
  return { cards, matching: asRows<{ n: number }>(counts)[0]?.n ?? 0, total };
}
