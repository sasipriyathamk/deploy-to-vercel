import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { QUOTE_JUMP_MULTIPLE, peakWithoutSpike } from "@/lib/logic/quote-tick";

export type PeakSample = { mint: string; peak: number | null; entry: number | null; current: number | null };

/** Stored peak is far above both the entry and the latest market cap, so it might be one bad print. */
export function peakLooksWild(peak: number | null, entry: number | null, current: number | null): boolean {
  if (peak == null || !(peak > 0)) return false;
  const ref = Math.max(entry ?? 0, current ?? 0);
  return ref > 0 && peak >= ref * QUOTE_JUMP_MULTIPLE;
}

/**
 * For peaks that are already a single-tick jump above both the entry and the current market cap, look at recent score
 * history. If that peak is an unconfirmed sample, return the highest accepted sample instead.
 * Other mints are omitted. One indexed read for the suspicious mints only.
 */
export async function correctedPeaks(db: AppDb, rows: PeakSample[]): Promise<Map<string, number>> {
  const suspects = rows.filter((row) => peakLooksWild(row.peak, row.entry, row.current));
  const out = new Map<string, number>();
  if (suspects.length === 0) return out;
  const mints = [...new Set(suspects.map((row) => row.mint))];
  const hist = asRows<{ mint: string; mcap_usd: unknown }>(await db.execute(sql`
    SELECT mint, mcap_usd FROM (
      SELECT mint, mcap_usd, observed_at,
        row_number() OVER (PARTITION BY mint ORDER BY observed_at DESC) AS n
      FROM token_score_history
      WHERE mcap_usd > 0 AND mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))
    ) s
    WHERE n <= 400
    ORDER BY mint, observed_at ASC`));
  const byMint = new Map<string, number[]>();
  for (const row of hist) {
    const mc = asNumber(row.mcap_usd);
    if (mc == null) continue;
    const mint = String(row.mint);
    const list = byMint.get(mint);
    if (list) list.push(mc);
    else byMint.set(mint, [mc]);
  }
  for (const row of suspects) {
    const samples = byMint.get(row.mint) ?? [];
    const next = peakWithoutSpike(row.peak, samples);
    if (next != null && row.peak != null && next < row.peak * 0.99) out.set(row.mint, next);
  }
  return out;
}
