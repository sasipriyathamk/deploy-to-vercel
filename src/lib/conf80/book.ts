import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";

function num(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const GAIN_SQL = `CASE
  WHEN c.entry_price_usd IS NOT NULL AND c.entry_price_usd > 0 AND t.last_price_usd IS NOT NULL
    THEN (t.last_price_usd / c.entry_price_usd - 1) * 100
  WHEN c.entry_mcap_usd IS NOT NULL AND c.entry_mcap_usd > 0 AND t.last_mcap_usd IS NOT NULL
    THEN (t.last_mcap_usd / c.entry_mcap_usd - 1) * 100
  ELSE c.gain_pct
END`;

const PEAK_GAIN_SQL = `CASE
  WHEN c.entry_price_usd IS NOT NULL AND c.entry_price_usd > 0 AND COALESCE(
    CASE WHEN t.last_price_usd IS NOT NULL AND (c.peak_price_usd IS NULL OR t.last_price_usd > c.peak_price_usd) THEN t.last_price_usd ELSE c.peak_price_usd END,
    t.last_price_usd
  ) IS NOT NULL
    THEN (COALESCE(
      CASE WHEN t.last_price_usd IS NOT NULL AND (c.peak_price_usd IS NULL OR t.last_price_usd > c.peak_price_usd) THEN t.last_price_usd ELSE c.peak_price_usd END,
      t.last_price_usd
    ) / c.entry_price_usd - 1) * 100
  WHEN c.entry_mcap_usd IS NOT NULL AND c.entry_mcap_usd > 0 AND COALESCE(
    CASE WHEN t.last_mcap_usd IS NOT NULL AND (c.peak_mcap_usd IS NULL OR t.last_mcap_usd > c.peak_mcap_usd) THEN t.last_mcap_usd ELSE c.peak_mcap_usd END,
    t.last_mcap_usd
  ) IS NOT NULL
    THEN (COALESCE(
      CASE WHEN t.last_mcap_usd IS NOT NULL AND (c.peak_mcap_usd IS NULL OR t.last_mcap_usd > c.peak_mcap_usd) THEN t.last_mcap_usd ELSE c.peak_mcap_usd END,
      t.last_mcap_usd
    ) / c.entry_mcap_usd - 1) * 100
  ELSE c.peak_gain_pct
END`;

/** Refresh locks from tokens already in the DB. No external API calls. Never throws. */
export async function runConf80Step(db: AppDb): Promise<{ locked: number; updated: number; note?: string }> {
  try {
    return await syncConf80(db);
  } catch (error) {
    console.error("[keel] conf80", error);
    return { locked: 0, updated: 0, note: "sync failed" };
  }
}

export async function syncConf80(db: AppDb): Promise<{ locked: number; updated: number }> {
  const inserted = asRows<{ n: unknown }>(
    await db.execute(sql.raw(`
      WITH ins AS (
        INSERT INTO conf80_locks (
          mint, symbol, locked_at, entry_confidence, entry_price_usd, entry_mcap_usd, entry_liq_usd,
          cur_confidence, cur_price_usd, cur_mcap_usd, gain_pct,
          peak_price_usd, peak_mcap_usd, peak_gain_pct, peak_at, min_confidence, last_updated_at
        )
        SELECT
          t.mint, t.symbol, now(), t.confidence, t.last_price_usd, t.last_mcap_usd, t.last_liq_usd,
          t.confidence, t.last_price_usd, t.last_mcap_usd, 0,
          t.last_price_usd, t.last_mcap_usd, 0, now(), t.confidence, now()
        FROM tokens t
        WHERE t.confidence > 80
          AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)
        RETURNING mint
      )
      SELECT COUNT(*)::int AS n FROM ins
    `)),
  );
  const updated = asRows<{ n: unknown }>(
    await db.execute(sql.raw(`
      WITH upd AS (
        UPDATE conf80_locks c SET
          symbol = COALESCE(t.symbol, c.symbol),
          cur_confidence = t.confidence,
          cur_price_usd = t.last_price_usd,
          cur_mcap_usd = t.last_mcap_usd,
          gain_pct = ${GAIN_SQL},
          peak_price_usd = CASE
            WHEN t.last_price_usd IS NOT NULL AND (c.peak_price_usd IS NULL OR t.last_price_usd > c.peak_price_usd) THEN t.last_price_usd
            ELSE c.peak_price_usd
          END,
          peak_mcap_usd = CASE
            WHEN t.last_mcap_usd IS NOT NULL AND (c.peak_mcap_usd IS NULL OR t.last_mcap_usd > c.peak_mcap_usd) THEN t.last_mcap_usd
            ELSE c.peak_mcap_usd
          END,
          peak_gain_pct = ${PEAK_GAIN_SQL},
          peak_at = CASE
            WHEN (t.last_price_usd IS NOT NULL AND (c.peak_price_usd IS NULL OR t.last_price_usd > c.peak_price_usd))
              OR (t.last_mcap_usd IS NOT NULL AND (c.peak_mcap_usd IS NULL OR t.last_mcap_usd > c.peak_mcap_usd))
            THEN now()
            ELSE c.peak_at
          END,
          min_confidence = CASE
            WHEN t.confidence IS NULL THEN c.min_confidence
            WHEN c.min_confidence IS NULL THEN t.confidence
            ELSE LEAST(c.min_confidence, t.confidence)
          END,
          last_updated_at = now()
        FROM tokens t
        WHERE t.mint = c.mint
        RETURNING c.mint
      )
      SELECT COUNT(*)::int AS n FROM upd
    `)),
  );
  return { locked: num(inserted[0]?.n) ?? 0, updated: num(updated[0]?.n) ?? 0 };
}

export type Conf80Row = {
  mint: string;
  symbol: string | null;
  lockedAt: string | null;
  entryConfidence: number;
  curConfidence: number | null;
  minConfidence: number | null;
  entryMcapUsd: number | null;
  curMcapUsd: number | null;
  peakMcapUsd: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
};

export type Conf80Hit = { label: string; count: number; pct: number };

export type Conf80Summary = {
  count: number;
  inProfit: number;
  inProfitPct: number;
  hits: Conf80Hit[];
  now: { max: number | null; min: number | null; median: number | null };
  peak: { max: number | null; min: number | null; median: number | null };
  rows: Conf80Row[];
};

const HIT_LEVELS: { label: string; min: number }[] = [
  { label: "+25%", min: 25 },
  { label: "+50%", min: 50 },
  { label: "2x", min: 100 },
  { label: "3x", min: 200 },
  { label: "5x", min: 400 },
  { label: "10x", min: 900 },
];

export async function conf80Summary(db: AppDb): Promise<Conf80Summary> {
  await syncConf80(db);
  const raw = asRows<{
    mint: string;
    symbol: string | null;
    locked_at: Date | string | null;
    entry_confidence: unknown;
    cur_confidence: unknown;
    min_confidence: unknown;
    entry_mcap_usd: unknown;
    cur_mcap_usd: unknown;
    peak_mcap_usd: unknown;
    gain_pct: unknown;
    peak_gain_pct: unknown;
  }>(
    await db.execute(sql.raw(`
      SELECT mint, symbol, locked_at, entry_confidence, cur_confidence, min_confidence,
             entry_mcap_usd, cur_mcap_usd, peak_mcap_usd, gain_pct, peak_gain_pct
      FROM conf80_locks
      ORDER BY peak_gain_pct DESC NULLS LAST, gain_pct DESC NULLS LAST, locked_at DESC
    `)),
  );
  const rows: Conf80Row[] = raw.map((row) => ({
    mint: row.mint,
    symbol: row.symbol,
    lockedAt: row.locked_at ? new Date(row.locked_at).toISOString() : null,
    entryConfidence: num(row.entry_confidence) ?? 0,
    curConfidence: num(row.cur_confidence),
    minConfidence: num(row.min_confidence),
    entryMcapUsd: num(row.entry_mcap_usd),
    curMcapUsd: num(row.cur_mcap_usd),
    peakMcapUsd: num(row.peak_mcap_usd),
    gainPct: num(row.gain_pct),
    peakGainPct: num(row.peak_gain_pct),
  }));
  const gains = rows.map((r) => r.gainPct).filter((n): n is number => n != null);
  const peaks = rows.map((r) => r.peakGainPct).filter((n): n is number => n != null);
  const count = rows.length;
  const inProfit = gains.filter((n) => n > 0).length;
  const hits = HIT_LEVELS.map(({ label, min }) => {
    const hitCount = peaks.filter((n) => n >= min).length;
    return { label, count: hitCount, pct: count ? (hitCount / count) * 100 : 0 };
  });
  return {
    count,
    inProfit,
    inProfitPct: count ? (inProfit / count) * 100 : 0,
    hits,
    now: {
      max: gains.length ? Math.max(...gains) : null,
      min: gains.length ? Math.min(...gains) : null,
      median: median(gains),
    },
    peak: {
      max: peaks.length ? Math.max(...peaks) : null,
      min: peaks.length ? Math.min(...peaks) : null,
      median: median(peaks),
    },
    rows,
  };
}
