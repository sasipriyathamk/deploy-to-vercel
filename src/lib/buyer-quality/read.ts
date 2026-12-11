import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { buyerQuality, type RankReading } from "./score";

export async function loadBuyerQuality(db: AppDb, mint: string, asOf = Date.now()) {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT observed_at, holder_count, smart_degen_count, buy_pressure,
           metrics->>'swaps1h' AS swaps, metrics->>'botDegenRate' AS bots,
           bundler_rate, top10_rate
    FROM token_score_history
    WHERE mint = ${mint} AND source = 'rank' AND observed_at <= ${new Date(asOf).toISOString()}::timestamptz
    ORDER BY observed_at DESC, id DESC
    LIMIT 150
  `));
  const readings = new Map<number, RankReading>();
  for (const row of rows) {
    const at = asDate(row.observed_at)?.getTime();
    if (at == null || readings.has(at)) continue;
    readings.set(at, {
      at, holders: asNumber(row.holder_count), smart: asNumber(row.smart_degen_count),
      buy: asNumber(row.buy_pressure), swaps: asNumber(row.swaps), bots: asNumber(row.bots),
      bundlers: asNumber(row.bundler_rate), top10: asNumber(row.top10_rate),
    });
  }
  const history = [...readings.values()];
  return {
    latest: buyerQuality(history, asOf),
    history: history.slice(0, 24).map((reading) => buyerQuality(history, reading.at)),
  };
}
