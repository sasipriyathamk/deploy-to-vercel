import { sql } from 'drizzle-orm';
import type { AppDb } from '@/lib/db';
import { asRows } from '@/lib/db/rows';

/** One append-only summary of the first time the stage sees the mint. Its timestamp is
 * observation time, not a claim that the market quote was available at first_seen_at.
 * Existing raw_events, token_checks, snapshots and first_seen fields remain authoritative.
 * No calls, no score/promote/lock updates, no eligibility filter, no invented quote. */
export async function captureDiscoveryObservations(db:AppDb,limit=500):Promise<number> {
  const cap=Math.max(0,Math.min(500,Math.floor(limit)));
  const result=await db.execute(sql`INSERT INTO keel_discovery_observations (
    mint,first_seen_at,price_at,first_seen_mcap_usd,current_mcap_usd,current_liq_usd,
    held_mcap_usd,sniper_hold,token_status,confidence,market_source,quote_state)
    SELECT t.mint,t.first_seen_at,t.price_at,t.first_seen_mcap_usd,t.last_mcap_usd,t.last_liq_usd,
      t.sniper_hold_mcap_usd,t.sniper_hold,t.status,t.confidence,t.market_source,
      CASE WHEN t.last_mcap_usd IS NULL OR t.last_mcap_usd<=0 OR t.last_liq_usd IS NULL OR t.last_liq_usd<=0 THEN 'missing'
           WHEN t.price_at IS NULL OR t.price_at < now()-interval '15 minutes' THEN 'stale' ELSE 'present' END
    FROM tokens t WHERE NOT EXISTS(SELECT 1 FROM keel_discovery_observations o WHERE o.mint=t.mint)
    ORDER BY t.first_seen_at DESC NULLS LAST,t.mint LIMIT ${cap}
    ON CONFLICT DO NOTHING RETURNING mint`);
  return asRows(result).length;
}
