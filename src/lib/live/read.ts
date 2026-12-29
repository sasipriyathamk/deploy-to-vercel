import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { GAIN_SQL, PEAK_AT_SQL, PEAK_GAIN_SQL } from "@/lib/conf80/book";
import { drawdownFrom } from "@/lib/tokens/view";
import type { LiveRow } from "@/lib/live/types";

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const ms = (v: unknown): number | null => (v ? new Date(v as string).getTime() : null);

/**
 * Compact current/peak numbers straight from the DB (no provider calls). Lock gains use the same live
 * expressions as the board (current market cap vs lock entry, peak = max(stored OHLCV peak, current)).
 */
export async function readLive(db: AppDb, scope: "locks" | "board" | "token", mint?: string): Promise<LiveRow[]> {
  const where =
    scope === "token" ? sql`t.mint = ${mint ?? ""}`
    : scope === "locks" ? sql`c.mint IS NOT NULL`
    : sql`(c.mint IS NOT NULL OR t.status IN ('watching', 'candidate'))`;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT t.mint, t.confidence, t.last_price_usd, t.last_mcap_usd, t.price_at,
      t.gain_pct, t.ath_gain_pct, t.ath_mcap_usd, t.ath_at,
      c.mint AS lock_mint, c.peak_mcap_usd AS lock_peak_mcap,
      ${sql.raw(PEAK_AT_SQL)} AS lock_peak_at,
      CASE WHEN c.mint IS NOT NULL THEN ${sql.raw(GAIN_SQL)} END AS lock_gain,
      CASE WHEN c.mint IS NOT NULL THEN ${sql.raw(PEAK_GAIN_SQL)} END AS lock_peak_gain
    FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE ${where}`));
  return rows.map((r) => {
    const mcap = num(r.last_mcap_usd);
    const locked = r.lock_mint != null;
    const tokenPeak = Math.max(num(r.ath_mcap_usd) ?? 0, mcap ?? 0) || null;
    const lockPeak = locked ? (Math.max(num(r.lock_peak_mcap) ?? 0, mcap ?? 0) || null) : null;
    return {
      m: String(r.mint),
      cf: num(r.confidence),
      p: num(r.last_price_usd),
      c: mcap,
      at: ms(r.price_at),
      g: num(r.gain_pct),
      pg: num(r.ath_gain_pct),
      pk: tokenPeak,
      pt: ms(r.ath_at),
      dd: drawdownFrom(mcap, tokenPeak),
      lk: locked ? { g: num(r.lock_gain), pg: num(r.lock_peak_gain), pk: lockPeak, pt: ms(r.lock_peak_at), dd: drawdownFrom(mcap, lockPeak) } : null,
    };
  });
}

