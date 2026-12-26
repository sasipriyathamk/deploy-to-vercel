import { activeHolders, activeTop10, activeInsider } from "@/lib/ui/ownership-sql";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";

export const PRO_MIN_CONFIDENCE = 90;

export function isProConfidence(value: number | null | undefined): boolean {
  return value != null && value >= PRO_MIN_CONFIDENCE && value <= 100;
}

/** Use the quote and metrics stored alongside the published score. */
export const tokenMetrics = sql`jsonb_build_object(
  'safety', t.gmgn->'safety', 'momentum', t.gmgn->'momentum', 'flow', t.gmgn->'flow',
  'liq', t.last_liq_usd, 'holders', ${activeHolders},
  'bundler', CASE WHEN jsonb_typeof(t.gmgn->'bundlerRate') = 'number' THEN (t.gmgn->>'bundlerRate')::numeric * 100 END, 'top10', ${activeTop10},
  'insiders', ${activeInsider}, 'dev', CASE WHEN jsonb_typeof(t.gmgn->'devHoldRate') = 'number' THEN (t.gmgn->>'devHoldRate')::numeric * 100 END,
  'kol', t.gmgn->'renowned', 'smart', t.gmgn->'smartDegen', 'chgH1', t.last_price_change_h1,
  'volMc', CASE WHEN t.last_mcap_usd > 0 THEN t.last_vol_h1 / t.last_mcap_usd END)`;

export async function recordProConfidence(db: Pick<AppDb, "execute">, mint: string, at: Date, mcap: number | null) {
  await db.execute(sql`INSERT INTO pro_confidence_readings (mint, at, confidence, mcap, snapshot)
    SELECT t.mint, ${at}, t.confidence, ${mcap}::float8, ${tokenMetrics}
    FROM tokens t WHERE t.mint = ${mint} AND t.confidence BETWEEN ${PRO_MIN_CONFIDENCE} AND 100
    ON CONFLICT (mint) DO UPDATE SET at = EXCLUDED.at, confidence = EXCLUDED.confidence,
      mcap = EXCLUDED.mcap, snapshot = EXCLUDED.snapshot
    WHERE EXCLUDED.at < pro_confidence_readings.at`);
}
