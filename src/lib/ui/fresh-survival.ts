import { sql } from "drizzle-orm";
import { asRows, asNumber, asDate } from "@/lib/db/rows";
import type { AppDb } from "@/lib/db/index";
import { entryEvidence, classifySurvival, drawdown } from "./fresh-survival-logic";
/** Persistent independent lock sessions. PumpSwap migration evidence only. */
export const FRESH_SURVIVAL_SQL = `WITH evidence AS (
 SELECT e.mint,e.locked_at,e.entry_mcap_usd,e.entry_price_usd,e.entry_confidence,e.entry_liq_usd,e.symbol,
 e.peak_mc,e.peak_price,e.peak_at,e.pre_at,e.pre_dex,e.pre_migrated,e.pre_gmgn_at,e.pre_gmgn_exchange,e.prior_pool,
 jsonb_build_object('buysM5',e.entry_snapshot->'buysM5','sellsM5',e.entry_snapshot->'sellsM5') entry_snapshot,
 t.image_url,t.price_at,t.last_price_usd,t.last_mcap_usd,COALESCE(t.graduated,false) OR a.pool_at IS NOT NULL AS graduated,a.observed_at pool_seen_at,a.pool_at
 FROM fresh_lifecycle_entries e LEFT JOIN tokens t ON t.mint=e.mint
 LEFT JOIN LATERAL(SELECT observed_at,pair_created_at pool_at FROM fresh_lifecycle_quotes WHERE mint=e.mint AND locked_at=e.locked_at AND dex='pumpswap' AND pair_created_at IS NOT NULL ORDER BY observed_at LIMIT 1) a ON true
), quotes AS (
 SELECT e.mint,e.locked_at,q.observed_at at,q.mc,q.source src FROM evidence e JOIN fresh_lifecycle_quotes q USING(mint,locked_at)
 WHERE e.pool_at>=e.locked_at AND q.observed_at>=e.pool_at AND q.dex IN ('pumpswap','pump_amm') AND q.mc>0
), baseline AS (
 SELECT DISTINCT ON(mint,locked_at) mint,locked_at,at base_at,mc base_mc,src FROM quotes ORDER BY mint,locked_at,at,src
), series AS (
 SELECT q.*,b.base_at,b.base_mc,max(q.mc) OVER(PARTITION BY q.mint,q.locked_at ORDER BY q.at,q.src ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) running_high
 FROM quotes q JOIN baseline b USING(mint,locked_at)
), measures AS (
 SELECT mint,locked_at,count(*) n,count(DISTINCT at) FILTER(WHERE at>base_at AND at<=base_at+interval '30 min') n30,count(DISTINCT at) FILTER(WHERE at>base_at AND at<=base_at+interval '60 min') n60,
 min(mc) FILTER(WHERE at<=base_at+interval '30 min') low30,min(mc) FILTER(WHERE at<=base_at+interval '60 min') low60,
 max(100*(1-mc/running_high)) FILTER(WHERE at<=base_at+interval '60 min') peak_dd60,
 max(mc) post_peak,min(mc) post_min,max(at) FILTER(WHERE at<=base_at+interval '60 min') coverage_at
 FROM series GROUP BY mint,locked_at
), trough AS (
 SELECT DISTINCT ON(mint,locked_at) mint,locked_at,at low_at,mc FROM series WHERE at<=base_at+interval '60 min' ORDER BY mint,locked_at,mc,at
), latest AS (
 SELECT DISTINCT ON(mint,locked_at) mint,locked_at,at latest_at,mc latest_mc FROM quotes ORDER BY mint,locked_at,at DESC,src
), reclaim AS (
 SELECT s.mint,s.locked_at,min(s.at) reclaim_at FROM series s JOIN trough t USING(mint,locked_at) WHERE s.at>t.low_at AND t.mc<s.base_mc AND s.mc>=s.base_mc GROUP BY s.mint,s.locked_at
), revival AS (
 SELECT mint,locked_at,min(observed_at) FILTER(WHERE observed_at>first_low AND mc>=5000) revived_at
 FROM (SELECT mint,locked_at,observed_at,mc,
   min(observed_at) FILTER(WHERE mc>0 AND mc<5000) OVER(PARTITION BY mint,locked_at) first_low
   FROM fresh_lifecycle_quotes WHERE observed_at>=locked_at AND mc>0) q
 GROUP BY mint,locked_at
), current_quote AS (
 SELECT DISTINCT ON(mint,locked_at) mint,locked_at,observed_at current_at,mc current_mc,price current_price,liq current_liq FROM fresh_lifecycle_quotes WHERE mc>0 OR price>0 ORDER BY mint,locked_at,observed_at DESC,source
)
SELECT e.*,b.base_at,b.base_mc,b.src,m.n,m.n30,m.n60,m.low30,m.low60,m.peak_dd60,m.post_peak,m.post_min,m.coverage_at,t.low_at,l.latest_at,l.latest_mc,r.reclaim_at,v.revived_at,logs.samples,cur.current_at,cur.current_mc,cur.current_price,cur.current_liq FROM evidence e LEFT JOIN baseline b USING(mint,locked_at) LEFT JOIN measures m USING(mint,locked_at) LEFT JOIN trough t USING(mint,locked_at) LEFT JOIN latest l USING(mint,locked_at) LEFT JOIN reclaim r USING(mint,locked_at) LEFT JOIN revival v USING(mint,locked_at) LEFT JOIN current_quote cur USING(mint,locked_at) LEFT JOIN LATERAL(SELECT jsonb_agg(to_jsonb(z) ORDER BY z.observed_at DESC) samples FROM (SELECT observed_at,source,dex,mc,price,liq,vol5,buys,sells FROM fresh_lifecycle_quotes WHERE mint=e.mint AND locked_at=e.locked_at ORDER BY observed_at DESC LIMIT 12) z) logs ON true ORDER BY e.locked_at DESC`;
const ms = (v:unknown)=>asDate(v)?.getTime() ?? null;
const bool=(v:unknown)=>v===true || v==="true" || v==="t";
const str=(v:unknown)=>typeof v==="string"?v:null;
export async function loadFreshSurvival(db:AppDb,now=Date.now()) {
 const rows=asRows<Record<string,unknown>>(await db.execute(sql.raw(FRESH_SURVIVAL_SQL)));
 return rows.map(r=>{
  const lockAt=ms(r.locked_at)??0,poolAt=ms(r.pool_at),baseAt=ms(r.base_at),base=asNumber(r.base_mc),latest=asNumber(r.latest_mc),latestAt=ms(r.latest_at),n30=asNumber(r.n30)??0,n60=asNumber(r.n60)??0,coverageAt=ms(r.coverage_at),low60=asNumber(r.low60),reclaimAt=ms(r.reclaim_at);
  const entry=entryEvidence({lockAt,preAt:ms(r.pre_at),preDex:str(r.pre_dex),preMigrated:bool(r.pre_migrated),priorPool:bool(r.prior_pool),preGmgnAt:ms(r.pre_gmgn_at),preGmgnExchange:str(r.pre_gmgn_exchange),poolAt});
  const state=classifySurvival({entry,graduated:bool(r.graduated),poolAt,baseAt,base,latest,latestAt,n60,coverageAt,low60,reclaimAt,now});
  const entryMc=asNumber(r.entry_mcap_usd),entryPrice=asNumber(r.entry_price_usd),peakMc=asNumber(r.peak_mc),peakPrice=asNumber(r.peak_price); const peakX=entryPrice&&peakPrice?peakPrice/entryPrice:entryMc&&peakMc?peakMc/entryMc:null;
  const quoteAt=ms(r.current_at),tokenAt=ms(r.price_at),useToken=tokenAt!=null&&tokenAt>=lockAt&&(quoteAt==null||tokenAt>quoteAt);
  return {samples:Array.isArray(r.samples)?r.samples as {observed_at:string;source:string;dex:string|null;mc:number|null;price:number|null;liq:number|null;vol5:number|null;buys:number|null;sells:number|null}[]:[],peakX,peakMc,peakAt:ms(r.peak_at),entryPrice,entryLiq:asNumber(r.entry_liq_usd),currentMc:useToken?asNumber(r.last_mcap_usd):asNumber(r.current_mc),currentPrice:useToken?asNumber(r.last_price_usd):asNumber(r.current_price),currentAt:useToken?tokenAt:quoteAt,currentLiq:asNumber(r.current_liq),imageUrl:str(r.image_url),entrySnapshot:r.entry_snapshot as Record<string,unknown>|null,revivedAt:ms(r.revived_at),mint:String(r.mint),symbol:String(r.symbol??String(r.mint).slice(0,6)),lockAt,entryMc:asNumber(r.entry_mcap_usd),confidence:asNumber(r.entry_confidence),entry,state,graduated:bool(r.graduated),poolAt,seenAt:ms(r.pool_seen_at),baseAt,base,source:str(r.src),n30,n60,coverageAt,low30:n30?asNumber(r.low30):null,low60:n60?low60:null,dd30:drawdown(base,asNumber(r.low30),n30),dd60:drawdown(base,low60,n60),peakDD60:n60?asNumber(r.peak_dd60):null,postPeak:asNumber(r.post_peak),postMin:asNumber(r.post_min),latest,latestAt,reclaimAt,lowAt:ms(r.low_at)};
 });
}
