import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";

export type ConfidenceEntry = {
  at: string;
  confidence: number;
  mcapUsd: number | null;
  priceUsd: number | null;
  symbol: string | null;
  name: string | null;
  source: "published" | "lock" | "intel" | "history";
};

export async function confidenceEntries(db: AppDb, mints: string[]): Promise<Map<string, ConfidenceEntry>> {
  if (!mints.length) return new Map();
  const ids = sql.join(mints.map((mint) => sql`${mint}`), sql`, `);
  const result = await db.execute(sql`
    WITH candidates AS (
      SELECT mint, observed_at AS at, confidence, mcap_usd, price_usd,
        symbol, name, 'published' AS source, 1 AS priority
      FROM confidence_entries WHERE mint IN (${ids})
      UNION ALL
      SELECT mint, locked_at, entry_confidence, entry_mcap_usd, entry_price_usd,
        symbol, NULL, 'lock', 2
      FROM conf80_locks WHERE entry_confidence > 85 AND mint IN (${ids})
      UNION ALL
      SELECT mint, entry_at, (snapshot->>'conf')::int, entry_mcap_usd, entry_price_usd,
        NULL, NULL, 'intel', 3
      FROM intel_entries WHERE NOT approx AND COALESCE(snapshot->>'conf', '') ~ '^[0-9]{1,3}$'
        AND (CASE WHEN COALESCE(snapshot->>'conf', '') ~ '^[0-9]{1,3}$' THEN (snapshot->>'conf')::int END) > 85
        AND mint IN (${ids})
      UNION ALL
      SELECT h.mint, h.observed_at, h.confidence, h.mcap_usd, h.price_usd,
        NULL, NULL, 'history', 4
      FROM (
        SELECT DISTINCT ON (mint) mint, observed_at, confidence, mcap_usd, price_usd
        FROM token_score_history WHERE confidence > 85 AND mint IN (${ids})
        ORDER BY mint, observed_at, id
      ) h
    )
    SELECT DISTINCT ON (mint) * FROM candidates WHERE at IS NOT NULL
    ORDER BY mint, at, priority`);
  return new Map(asRows<Record<string, unknown>>(result).map((r) => [String(r.mint), {
    at: asDate(r.at)!.toISOString(),
    confidence: asNumber(r.confidence)!,
    mcapUsd: asNumber(r.mcap_usd),
    priceUsd: asNumber(r.price_usd),
    symbol: typeof r.symbol === "string" ? r.symbol : null,
    name: typeof r.name === "string" ? r.name : null,
    source: r.source as ConfidenceEntry["source"],
  }]));
}
