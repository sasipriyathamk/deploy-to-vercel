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
    let walletsAdded = 0;
    let profiles = 0;
    for (const figure of [...batch.figures].sort((a, b) => a.slug.localeCompare(b.slug))) {
      const updated = asRows(await tx.execute(sql`
        INSERT INTO public_figures (slug, name, handle, socials, tokens, observed_at)
        VALUES (${figure.slug}, ${figure.name}, ${figure.handle}, ${JSON.stringify(figure.socials)}::jsonb,
          ${JSON.stringify(figure.tokens)}::jsonb, ${batch.observedAt}::timestamptz)
        ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, handle = EXCLUDED.handle, socials = EXCLUDED.socials,
          tokens = EXCLUDED.tokens, observed_at = EXCLUDED.observed_at
        WHERE public_figures.observed_at <= EXCLUDED.observed_at
        RETURNING slug
      `));
      if (!updated.length) continue;
      profiles++;
      await tx.execute(sql`DELETE FROM public_figure_wallets WHERE slug = ${figure.slug}`);
      for (const wallet of [...figure.wallets].sort((a, b) => a.address.localeCompare(b.address))) {
        await tx.execute(sql`INSERT INTO public_figure_wallets (slug, address, label)
          VALUES (${figure.slug}, ${wallet.address}, ${wallet.label})
          ON CONFLICT (slug, address) DO NOTHING`);
        const added = asRows(await tx.execute(sql`INSERT INTO wallets (address, label, enabled)
          VALUES (${wallet.address}, ${figure.name}, false)
          ON CONFLICT (address) DO NOTHING RETURNING address`));
        walletsAdded += added.length;
      }
    }
    return { profiles, walletsAdded };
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
    await tx.execute(sql`INSERT INTO wallet_follow_wallets (address, label, enabled) VALUES (${address}, ${label}, ${enabled})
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
