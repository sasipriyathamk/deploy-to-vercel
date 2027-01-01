import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows,asJson,asDate} from "@/lib/db/rows";
import {validMarketReceipt,trueMarketCap,type MarketReceipt} from "@/lib/logic/market-receipt.mjs";

export const QUIET_ARCHIVE_REASON="quiet_sub5k_24h";
// Never use unknown volume, stale or inferred MC, a changed pool, or one isolated quote.
export function quietPair(mint:string,current:MarketReceipt|null,prior:MarketReceipt|null,now:number){
  if(!current||!prior||!validMarketReceipt(current,mint,now,2*3600000)||!validMarketReceipt(prior,mint,now,26*3600000))return false;
  if([current,prior].some(r=>r.source!=="dexscreener"||r.scope!=="pool"||r.capOrigin!=="dexscreener.marketCap"||
    r.fields.volH1==null||r.fields.volH1<0||r.fields.volH1>500))return false;
  const gap=current.observedAt-prior.observedAt,mc=trueMarketCap(current),old=trueMarketCap(prior);
  return current.pool===prior.pool&&gap>=1800000&&gap<=86400000&&mc!=null&&old!=null&&mc<5000&&old<5000&&Math.abs(mc/old-1)<=.2;
}
const protection=sql`
  AND NOT EXISTS(SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet AND w.enabled
      WHERE r.mint=t.mint AND r.side='buy' AND NOT r.err
        AND greatest(r.block_time,r.ingested_at)>=now()-interval '24 hours')
  AND NOT EXISTS(SELECT 1 FROM conf80_ready r WHERE r.mint=t.mint AND r.locked_at IS NULL AND r.passing)
  AND NOT EXISTS(SELECT 1 FROM keel_entry_signal_guard g WHERE g.mint=t.mint AND g.last_surface_at>=now()-interval '24 hours')
  AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=t.mint
      AND q.observed_at>=t.mcap_at-interval '24 hours' AND q.observed_at<=now())
`;
export async function archiveConfirmedDormant(db:AppDb,limit=8){
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`
    WITH due AS MATERIALIZED (
      SELECT t.mint,t.xmin::text revision,t.market_receipt,t.mcap_at,t.price_at,t.last_mcap_usd
      FROM tokens t WHERE t.status IN ('candidate','watching')
        AND t.first_seen_at<now()-interval '24 hours'
        AND t.last_mcap_usd>0 AND t.last_mcap_usd<5000
        AND t.mcap_at BETWEEN now()-interval '2 hours' AND now() AND t.price_at=t.mcap_at
        AND t.market_receipt->>'capOrigin'='dexscreener.marketCap'
        AND CASE WHEN jsonb_typeof(t.market_receipt->'fields'->'volH1')='number'
          THEN (t.market_receipt->'fields'->>'volH1')::float8 BETWEEN 0 AND 500 ELSE false END
        ${protection}
      ORDER BY t.mcap_at DESC,t.mint LIMIT 100
    )
    SELECT d.*,p.receipt prior FROM due d JOIN LATERAL (
      SELECT receipt FROM (
        SELECT coalesce(h.payload->'snap',h.payload)->'marketReceipt' receipt,h.checked_at
          FROM token_checks h WHERE h.mint=d.mint AND h.checked_at BETWEEN d.mcap_at-interval '24 hours' AND d.mcap_at-interval '30 minutes'
        UNION ALL
        SELECT o.receipt,o.observed_at FROM keel_entry_observations o WHERE o.mint=d.mint
          AND o.observed_at BETWEEN d.mcap_at-interval '24 hours' AND d.mcap_at-interval '30 minutes'
      ) h WHERE h.receipt->>'pool'=d.market_receipt->>'pool' AND h.receipt->>'capOrigin'='dexscreener.marketCap'
      ORDER BY checked_at DESC LIMIT 1
    ) p ON true`));
  const now=Date.now(),accepted=rows.flatMap(r=>{
    const mint=String(r.mint),current=asJson<MarketReceipt>(r.market_receipt),prior=asJson<MarketReceipt>(r.prior);
    return quietPair(mint,current,prior,now)&&current!.observedAt===asDate(r.mcap_at)?.getTime()&&current!.fields.mc===r.last_mcap_usd?
      [{mint,revision:String(r.revision),current,prior}]:[];
  }).slice(0,Math.max(0,Math.min(limit,25)));
  if(!accepted.length)return 0;
  const changed=asRows(await db.execute(sql`
    WITH archived AS (
      UPDATE tokens t SET status='archived',archive_reason=${QUIET_ARCHIVE_REASON},archived_at=now()
      FROM jsonb_to_recordset(${JSON.stringify(accepted)}::jsonb) a(mint text,revision text,current jsonb,prior jsonb)
      WHERE t.mint=a.mint AND t.xmin::text=a.revision AND t.status IN ('candidate','watching')
        AND t.mcap_at>=now()-interval '2 hours' ${protection}
      RETURNING t.mint,a.current,a.prior
    )
    INSERT INTO token_checks(mint,stage,passed,flags,payload)
      SELECT mint,'archive',true,jsonb_build_object('reason',${QUIET_ARCHIVE_REASON}::text,'reversible',true),
        jsonb_build_object('current',current,'prior',prior) FROM archived RETURNING mint`));
  return changed.length;
}
