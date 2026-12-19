import { sql } from "drizzle-orm";
import { asRows, asNumber, asDate } from "@/lib/db/rows";
import type { AppDb } from "@/lib/db/index";
import { entryEvidence, classifySurvival, drawdown } from "./fresh-survival-logic";
/** Read-only, bounded to newest 200 Fresh-tagged or current-curve locks in seven days. PumpSwap history only. */
export const FRESH_SURVIVAL_SQL = `WITH candidates AS (
 SELECT c.mint,c.symbol,c.locked_at,c.entry_mcap_usd,c.entry_confidence,t.graduated,t.dex_id,t.gmgn->>'exchange' gx
 FROM conf80_locks c JOIN tokens t USING(mint)
 WHERE (c.pre_graduation OR (NOT t.graduated AND lower(COALESCE(t.dex_id,'')) IN ('pumpfun','pump.fun','meteoradbc','launchlab','raydium_launchlab'))) AND c.locked_at >= now()-interval '7 days'
 AND (t.discovery_source IS NULL OR EXISTS (SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet WHERE r.mint=t.mint AND r.side='buy' AND COALESCE(r.err,false)=false))
 ORDER BY c.locked_at DESC LIMIT 200
), evidence AS (
 SELECT c.*,p.checked_at pre_at,p.dex pre_dex,p.migrated pre_migrated,g.observed_at pre_gmgn_at,g.exchange pre_gmgn_exchange,
 a.checked_at pool_seen_at,a.pool_at,
 EXISTS(SELECT 1 FROM token_checks ch WHERE ch.mint=c.mint AND ch.checked_at<=c.locked_at AND (ch.payload->'snap'->>'dexId' IN ('pumpswap','pump_amm') OR ch.payload->'snap'->>'migrated'='true')) prior_pool
 FROM candidates c
 LEFT JOIN LATERAL(SELECT checked_at,payload->'snap'->>'dexId' dex,payload->'snap'->>'migrated' migrated FROM token_checks WHERE mint=c.mint AND checked_at<=c.locked_at AND payload->'snap'->>'dexId' IS NOT NULL ORDER BY checked_at DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL(SELECT observed_at,metrics->>'exchange' exchange FROM token_score_history WHERE mint=c.mint AND observed_at<=c.locked_at AND metrics->>'exchange' IS NOT NULL ORDER BY observed_at DESC LIMIT 1) g ON true
 LEFT JOIN LATERAL(SELECT checked_at,CASE WHEN payload->'snap'->>'pairCreatedAt' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T' THEN (payload->'snap'->>'pairCreatedAt')::timestamptz END pool_at FROM token_checks WHERE mint=c.mint AND checked_at>c.locked_at AND payload->'snap'->>'dexId'='pumpswap' ORDER BY checked_at LIMIT 1) a ON true
), quotes AS (
 SELECT e.mint,ch.checked_at at,(ch.payload->'snap'->>'mcapUsd')::float8 mc,'dex_check' src
 FROM evidence e JOIN token_checks ch ON ch.mint=e.mint AND ch.checked_at>=e.pool_at
 WHERE e.pool_at>=e.locked_at AND ch.payload->'snap'->>'dexId'='pumpswap' AND jsonb_typeof(ch.payload->'snap'->'mcapUsd')='number' AND (ch.payload->'snap'->>'mcapUsd')::float8>0
 UNION ALL
 SELECT e.mint,h.observed_at,h.mcap_usd,'gmgn_history' FROM evidence e JOIN token_score_history h ON h.mint=e.mint AND h.observed_at>=e.pool_at
 WHERE e.pool_at>=e.locked_at AND h.metrics->>'exchange'='pump_amm' AND h.mcap_usd>0
), baseline AS (
 SELECT DISTINCT ON(mint) mint,at base_at,mc base_mc,src FROM quotes ORDER BY mint,at,src
), series AS (
 SELECT q.*,b.base_at,b.base_mc,max(q.mc) OVER(PARTITION BY q.mint ORDER BY q.at,q.src ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) running_high
 FROM quotes q JOIN baseline b USING(mint)
), measures AS (
 SELECT mint,count(*) n,count(*) FILTER(WHERE at>base_at AND at<=base_at+interval '30 min') n30,count(*) FILTER(WHERE at>base_at AND at<=base_at+interval '60 min') n60,
 min(mc) FILTER(WHERE at<=base_at+interval '30 min') low30,min(mc) FILTER(WHERE at<=base_at+interval '60 min') low60,
 max(100*(1-mc/running_high)) FILTER(WHERE at<=base_at+interval '60 min') peak_dd60,
 max(mc) post_peak,min(mc) post_min,max(at) FILTER(WHERE at<=base_at+interval '60 min') coverage_at
 FROM series GROUP BY mint
), trough AS (
 SELECT DISTINCT ON(mint) mint,at low_at,mc FROM series WHERE at<=base_at+interval '60 min' ORDER BY mint,mc,at
), latest AS (
 SELECT DISTINCT ON(mint) mint,at latest_at,mc latest_mc FROM quotes ORDER BY mint,at DESC,src
), reclaim AS (
 SELECT s.mint,min(s.at) reclaim_at FROM series s JOIN trough t USING(mint) WHERE s.at>t.low_at AND t.mc<s.base_mc AND s.mc>=s.base_mc GROUP BY s.mint
)
SELECT e.*,b.base_at,b.base_mc,b.src,m.n,m.n30,m.n60,m.low30,m.low60,m.peak_dd60,m.post_peak,m.post_min,m.coverage_at,t.low_at,l.latest_at,l.latest_mc,r.reclaim_at FROM evidence e LEFT JOIN baseline b USING(mint) LEFT JOIN measures m USING(mint) LEFT JOIN trough t USING(mint) LEFT JOIN latest l USING(mint) LEFT JOIN reclaim r USING(mint) ORDER BY e.locked_at DESC`;
const ms = (v:unknown)=>asDate(v)?.getTime() ?? null;
const bool=(v:unknown)=>v===true || v==="true" || v==="t";
const str=(v:unknown)=>typeof v==="string"?v:null;
export async function loadFreshSurvival(db:AppDb,now=Date.now()) {
 const rows=asRows<Record<string,unknown>>(await db.execute(sql.raw(FRESH_SURVIVAL_SQL)));
 return rows.map(r=>{
  const lockAt=ms(r.locked_at)??0,poolAt=ms(r.pool_at),baseAt=ms(r.base_at),base=asNumber(r.base_mc),latest=asNumber(r.latest_mc),latestAt=ms(r.latest_at),n30=asNumber(r.n30)??0,n60=asNumber(r.n60)??0,coverageAt=ms(r.coverage_at),low60=asNumber(r.low60),reclaimAt=ms(r.reclaim_at);
  const entry=entryEvidence({lockAt,preAt:ms(r.pre_at),preDex:str(r.pre_dex),preMigrated:bool(r.pre_migrated),priorPool:bool(r.prior_pool),preGmgnAt:ms(r.pre_gmgn_at),preGmgnExchange:str(r.pre_gmgn_exchange),poolAt});
  const state=classifySurvival({entry,graduated:bool(r.graduated),poolAt,baseAt,base,latest,latestAt,n60,coverageAt,low60,reclaimAt,now});
  return {mint:String(r.mint),symbol:String(r.symbol??String(r.mint).slice(0,6)),lockAt,entryMc:asNumber(r.entry_mcap_usd),confidence:asNumber(r.entry_confidence),entry,state,poolAt,seenAt:ms(r.pool_seen_at),baseAt,base,source:str(r.src),n30,n60,coverageAt,low30:n30?asNumber(r.low30):null,low60:n60?low60:null,dd30:drawdown(base,asNumber(r.low30),n30),dd60:drawdown(base,low60,n60),peakDD60:n60?asNumber(r.peak_dd60):null,postPeak:asNumber(r.post_peak),postMin:asNumber(r.post_min),latest,latestAt,reclaimAt,lowAt:ms(r.low_at)};
 });
}
