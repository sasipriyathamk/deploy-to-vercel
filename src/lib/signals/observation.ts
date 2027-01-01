import {sql} from "drizzle-orm";
/** Add to the canonical writer CTE; only accepted token rows become evidence. */
export function captureEntryObservations(source:ReturnType<typeof sql>){
  return sql`INSERT INTO keel_entry_observations(mint,observed_at,pool,receipt,buys,sells,volume)
    SELECT q0.mint,to_timestamp((q0.receipt->>'observedAt')::float8/1000),
      q0.receipt->>'pool',q0.receipt,q0.buys,q0.sells,q0.volume
    FROM ${source} JOIN saved s USING(mint)
    WHERE (((s.confidence>=70 OR EXISTS(SELECT 1 FROM conf80_locks c WHERE c.mint=s.mint)) AND (q0.receipt->'fields'->>'mc')::float8 BETWEEN 11000 AND 15000000)
      OR EXISTS(SELECT 1 FROM keel_entry_signal_guard g WHERE g.mint=s.mint AND g.last_surface_at>=now()-interval '7 days')
      OR EXISTS(SELECT 1 FROM keel_entry_observations o WHERE o.mint=s.mint AND o.observed_at>=now()-interval '24 hours'
        AND (o.receipt->'fields'->>'mc')::float8 BETWEEN 11000 AND 15000000))
      AND q0.receipt->>'source'='dexscreener' AND q0.receipt->>'scope'='pool'
      AND q0.receipt->>'capOrigin'='dexscreener.marketCap' AND q0.receipt->>'pool' IS NOT NULL
      AND q0.receipt->'fields'->>'mc' IS NOT NULL
    ON CONFLICT DO NOTHING RETURNING mint`;
}
