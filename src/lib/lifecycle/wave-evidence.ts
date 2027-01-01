import {sql,type SQL} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asDate,asJson,asNumber,asRows} from "@/lib/db/rows";
import {applyObservation,emptyLifeState,toPublic,type LifeObs,type LifePublic} from "@/lib/logic/lifecycle";
import {validMarketReceipt,trueMarketCap,type MarketReceipt} from "@/lib/logic/market-receipt.mjs";
import {RUNNER_QUOTE_JOIN_SQL,RUNNER_QUALIFICATION_SQL} from "@/lib/signals/priority";

const HOUR=3600000;
export const WAVE_PAGE=500;
export const WAVE_CACHE_MS=10*60000;
export type WavePoint={at:number;mc:number;confidence:number|null;liq:number|null;source:string;birth:number|null;volume:number|null;buyShare:number|null;hourlyMove:number|null};
export type WaveEpisode={phase:"pre-lock"|"post-lock"|"unlocked";high:WavePoint;dip:WavePoint;floor:WavePoint;recovery:WavePoint|null;reclaimedAt:number|null;maxGapMs:number;drawdownPct:number;durationMs:number|null};
export type WaveEvidence={version:2;computedAt:number;through:number|null;historyRows:number;excludedRows:number;gapCount:number;maxGapMs:number;sourceKey:string;life:LifePublic;episodes:WaveEpisode[]};
export type WaveRead={evidence:WaveEvidence|null;status:"current"|"cached-stale"|"unavailable";reason?:string};
type Context={firstSeenAt:number|null;firstMc:number|null;lockAt:number|null;lockMc:number|null;lockConf:number|null;firstQuote:WavePoint|null;current:WavePoint|null;sourceKey:string;cached:WaveEvidence|null;quarantines:number};
const epoch=(x:unknown)=>asDate(x)?.getTime()??null;
const positive=(x:unknown)=>{const n=asNumber(x);return n!=null&&n>0?n:null};
function birthOf(raw:unknown,observed:number,firstSeenAt:number|null){
 const v=positive(raw);if(v==null)return null;
 const at=v<1e12?v*1000:v;
 return at<=observed&&(firstSeenAt==null||at<=firstSeenAt+1000)?at:null;
}
const pct=(n:number,d:number)=>100*(1-n/d);

/** Full chronological, observation-only reconstruction. No later peak, safety, volume
 * or new pool creation clock is projected backwards. Old score state is never consumed. */
export function reconstructWaves(ctx:Pick<Context,"firstSeenAt"|"firstMc"|"lockAt"|"lockMc"|"lockConf"|"firstQuote"|"current"|"sourceKey">,history:WavePoint[],computedAt:number,historyRows=history.length,excludedRows=0):WaveEvidence {
 const anchor:WavePoint|null=ctx.lockAt!=null&&ctx.lockAt<=computedAt&&ctx.lockMc!=null&&ctx.lockMc>0?{at:ctx.lockAt,mc:ctx.lockMc,confidence:ctx.lockConf,liq:null,source:"frozen lock",birth:null,volume:null,buyShare:null,hourlyMove:null}:null;
 const points=[...history,...(ctx.firstQuote?[ctx.firstQuote]:[]),...(anchor?[anchor]:[]),...(ctx.current?[ctx.current]:[])]
   .filter(p=>p.at>0&&p.at<=computedAt&&p.mc>0&&Number.isFinite(p.mc))
   .sort((a,b)=>a.at-b.at||Number(a.source==="frozen lock")-Number(b.source==="frozen lock"));
 // Multiple observations at the same timestamp cannot be a chronological move.
 const series:WavePoint[]=[];
 for(const p of points){if(series.at(-1)?.at===p.at){if(p.source!=="frozen lock"||series.at(-1)?.source==="frozen lock")series[series.length-1]=p;}else series.push(p);}
 let state=emptyLifeState(),launch:number|null=null,local:WavePoint|null=null,prev:WavePoint|null=null,open:WaveEpisode|null=null;
 const episodes:WaveEpisode[]=[];let maxGapMs=0,gapCount=0;
 for(const p of series){
  const gap=prev?p.at-prev.at:0;maxGapMs=Math.max(maxGapMs,gap);if(gap>2*HOUR)gapCount++;
  // The first credible observed launch clock sticks; a later graduated pool is not a new token birth.
  const birth=birthOf(p.birth,p.at,ctx.firstSeenAt);if(launch==null&&birth!=null)launch=birth;
  const wasInDip=state.cursor.inDip;
  if(!wasInDip&&(!local||p.mc>local.mc))local=p;
  const obs:LifeObs={now:new Date(p.at),createdAt:launch==null?null:new Date(launch),firstSeenAt:ctx.firstSeenAt!=null&&ctx.firstSeenAt<=p.at?new Date(ctx.firstSeenAt):null,
   lockedAt:ctx.lockAt==null?null:new Date(ctx.lockAt),lockEntryMcap:ctx.lockMc,lockEntryConf:ctx.lockConf,
   confidence:p.confidence,mcapUsd:p.mc,peakMcapUsd:null,peakAt:null,volH1:p.volume,volH24:null,volM5:null,
   buysM5:null,sellsM5:null,buysH1:null,sellsH1:null,sniperBuySol:null,sniperStillHolding:null,
   firstSeenMcap:ctx.firstMc,lockPeakMcap:null,lockPeakAt:null};
  const next=applyObservation(state,obs);
  if(!wasInDip&&next.cursor.inDip&&local){
   open={phase:ctx.lockAt==null?"unlocked":p.at>=ctx.lockAt?"post-lock":"pre-lock",high:local,dip:p,floor:p,recovery:null,reclaimedAt:null,maxGapMs:gap,drawdownPct:pct(p.mc,local.mc),durationMs:null};
   episodes.push(open);
  }else if(open){
   open.maxGapMs=Math.max(open.maxGapMs,gap);
   if(p.mc<open.floor.mc){open.floor=p;open.drawdownPct=pct(p.mc,open.high.mc);}
   if(wasInDip&&!next.cursor.inDip){open.recovery=p;open.durationMs=p.at-open.dip.at;local=p;open=null;}
  }
  for(const e of episodes)if(e.recovery&&e.reclaimedAt==null&&p.at>=e.recovery.at&&p.mc>=e.high.mc)e.reclaimedAt=p.at;
  // An actual lock anchor may establish the first high of the post-lock path.
  if(!next.cursor.inDip&&(!local||p.mc>=local.mc))local=p;
  state=next;prev=p;
 }
 return {version:2,computedAt,through:series.at(-1)?.at??null,historyRows,excludedRows,gapCount,maxGapMs,sourceKey:ctx.sourceKey,life:toPublic(state),episodes};
}

async function context(db:AppDb,mint:string,now:number):Promise<Context|null>{
 const r=asRows<Record<string,unknown>>(await db.execute(sql`
 SELECT t.first_seen_at,t.first_seen_mcap_usd,t.first_seen_quote_at,t.mcap_at,t.price_at,t.last_mcap_usd,t.last_liq_usd,t.confidence,t.market_receipt,
 c.locked_at,c.entry_mcap_usd,c.entry_confidence,c.entry_liq_usd,
 l.memory->'wave_v2' AS cached,
 (SELECT h.id::text FROM token_score_history h WHERE h.mint=t.mint AND h.observed_at<=${new Date(now)} ORDER BY h.observed_at DESC,h.id DESC LIMIT 1) AS history_tail,
 (SELECT count(*)::int FROM market_quote_quarantine q WHERE q.mint=t.mint AND q.observed_at<=${new Date(now)}) AS quarantines
 FROM tokens t LEFT JOIN conf80_locks c USING(mint) LEFT JOIN token_lifecycle l USING(mint) WHERE t.mint=${mint}`))[0];
 if(!r)return null;
 const lockAt=epoch(r.locked_at),firstSeenAt=epoch(r.first_seen_at),firstMc=positive(r.first_seen_mcap_usd),quoteAt=epoch(r.first_seen_quote_at),clock=epoch(r.mcap_at);
 const receipt=asJson<MarketReceipt>(r.market_receipt);
 const point=(at:number,mc:number,confidence:number|null,liq:number|null,source:string):WavePoint=>({at,mc,confidence,liq,source,birth:null,volume:null,buyShare:null,hourlyMove:null});
 const current=receipt&&validMarketReceipt(receipt,mint,now,Number.MAX_SAFE_INTEGER)&&clock===receipt.observedAt&&trueMarketCap(receipt)===positive(r.last_mcap_usd)&&receipt.fields.liq===asNumber(r.last_liq_usd)&&epoch(r.price_at)===clock&&clock!=null&&positive(r.last_mcap_usd)!=null
   ?{...point(clock,positive(r.last_mcap_usd)!,asNumber(r.confidence),asNumber(r.last_liq_usd),"canonical quote"),volume:receipt.fields.volH1,hourlyMove:receipt.fields.changeH1}:null;
 const firstQuote=quoteAt!=null&&quoteAt<=now&&firstMc!=null?point(quoteAt,firstMc,null,null,"first capture receipt"):null;
 return {firstSeenAt,firstMc,lockAt,lockMc:positive(r.entry_mcap_usd),lockConf:asNumber(r.entry_confidence),firstQuote,current,
  sourceKey:JSON.stringify([r.history_tail??null,clock,positive(r.last_mcap_usd),lockAt,r.entry_mcap_usd??null,quoteAt,firstMc,r.quarantines??0]),
  cached:asJson<WaveEvidence>(r.cached),quarantines:asNumber(r.quarantines)??0};
}

/** Stable keyset cursor, including the exact SQL timestamp and ID. No oldest-400 ceiling.
 * If work exceeds its existing time budget, no partial replay replaces a complete receipt. */
async function fullHistory(db:AppDb,mint:string,now:number,deadline:number){
 let cursor:{at:string;id:string}|null=null,rows=0,excluded=0;const points:WavePoint[]=[];
 for(;;){
  if(Date.now()+350>=deadline)return null;
  const fence:SQL=cursor?sql`AND (h.observed_at,h.id)>(${cursor.at}::timestamptz,${cursor.id}::bigint)`:sql``;
  const page:Record<string,unknown>[]=asRows<Record<string,unknown>>(await db.execute(sql`
   SELECT h.id::text AS id,h.observed_at::text AS clock,h.observed_at,h.source,h.confidence,h.mcap_usd,h.liq_usd,h.buy_pressure,h.change_1h,
    h.metrics->>'createdAt' AS birth,h.metrics->>'volume1h' AS volume,
    EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=h.mint AND q.observed_at=h.observed_at) AS quarantined
   FROM token_score_history h WHERE h.mint=${mint} AND h.observed_at<=${new Date(now)} ${fence}
   ORDER BY h.observed_at,h.id LIMIT ${WAVE_PAGE}`));
  for(const h of page){rows++;const at=epoch(h.observed_at),mc=positive(h.mcap_usd);if(at==null||mc==null||h.quarantined===true){excluded++;continue;}
   points.push({at,mc,confidence:asNumber(h.confidence),liq:asNumber(h.liq_usd),source:String(h.source),birth:asNumber(h.birth),volume:asNumber(h.volume),buyShare:asNumber(h.buy_pressure),hourlyMove:asNumber(h.change_1h)});}
  if(page.length<WAVE_PAGE)return {points,rows,excluded};
  const tail:Record<string,unknown>=page.at(-1)!;cursor={at:String(tail.clock),id:String(tail.id)};
 }
}

const isCached=(e:WaveEvidence|null):e is WaveEvidence=>e?.version===2&&Number.isFinite(e.computedAt)&&Array.isArray(e.episodes);
export async function readWaveEvidence(db:AppDb,mint:string,deadline=Date.now()+6500,save=false):Promise<WaveRead>{
 const now=Date.now();let c:Context|null=null;
 try{
  c=await context(db,mint,now);if(!c)return {evidence:null,status:"unavailable",reason:"Token unavailable"};
  if(isCached(c.cached)&&c.cached.sourceKey===c.sourceKey&&now-c.cached.computedAt<WAVE_CACHE_MS&&c.cached.computedAt<=now)return {evidence:c.cached,status:"current"};
  const hist=await fullHistory(db,mint,now,deadline);
  if(!hist||Date.now()+100>=deadline)throw new Error("Replay budget reached");
  const e=reconstructWaves(c,hist.points,now,hist.rows,hist.excluded);
  if(Date.now()>=deadline)throw new Error("Replay budget reached");
  if(save)await db.execute(sql`UPDATE token_lifecycle SET memory=jsonb_set(COALESCE(memory,'{}'::jsonb),'{wave_v2}',${JSON.stringify(e)}::jsonb,true)
    WHERE mint=${mint} AND COALESCE((memory->'wave_v2'->>'computedAt')::bigint,0)<=${now}`);
  return {evidence:e,status:"current"};
 }catch{
  return isCached(c?.cached??null)?{evidence:c!.cached,status:"cached-stale",reason:"Complete refresh deferred; last complete replay shown"}:{evidence:null,status:"unavailable",reason:"Complete replay deferred; no partial count published"};
 }
}

/** Bounded work within the existing lifecycle stage. Top 30 first; newly locked
 * and active near-confidence tokens also get a rotating reserve. Existing score memory is untouched. */
export async function refreshWaveEvidenceBatch(db:AppDb,deadline:number){
 if(Date.now()+500>=deadline)return {requested:0,attempted:0,updated:0,deferred:0};
 const rs=asRows<{mint:string}>(await db.execute(sql`
 WITH top AS MATERIALIZED (
  SELECT t.mint, q.mc/c.entry_mcap_usd AS gain
  FROM tokens t JOIN conf80_locks c USING(mint) LEFT JOIN intel_live l USING(mint)
  ${sql.raw(RUNNER_QUOTE_JOIN_SQL)} WHERE ${sql.raw(RUNNER_QUALIFICATION_SQL)}
  ORDER BY gain DESC,t.mint LIMIT 30
 ), runners AS MATERIALIZED (
  SELECT top.mint,l.memory->'wave_v2'->>'computedAt' AS computed
  FROM top JOIN token_lifecycle l USING(mint)
  WHERE COALESCE((l.memory->'wave_v2'->>'computedAt')::bigint,0)<${Date.now()-WAVE_CACHE_MS}
  ORDER BY COALESCE((l.memory->'wave_v2'->>'computedAt')::bigint,0),top.mint LIMIT 16
 ), others AS (
  SELECT t.mint FROM tokens t JOIN token_lifecycle l USING(mint) LEFT JOIN conf80_locks c USING(mint)
  WHERE t.status IN ('watching','candidate') AND t.last_mcap_usd BETWEEN 11000 AND 15000000
    AND (c.locked_at>=now()-interval '24 hours' OR (t.confidence>=70 AND t.first_seen_at>=now()-interval '24 hours'))
    AND NOT EXISTS(SELECT 1 FROM top WHERE top.mint=t.mint)
    AND COALESCE((l.memory->'wave_v2'->>'computedAt')::bigint,0)<${Date.now()-WAVE_CACHE_MS}
  ORDER BY COALESCE((l.memory->'wave_v2'->>'computedAt')::bigint,0),t.mint LIMIT 4
 )
 SELECT mint FROM runners UNION ALL SELECT mint FROM others`));
 let attempted=0,updated=0;
 for(let i=0;i<rs.length;i+=3){
  if(Date.now()+600>=deadline)break;
  const batch=rs.slice(i,i+3);attempted+=batch.length;
  const results=await Promise.all(batch.map(r=>readWaveEvidence(db,r.mint,deadline,true)));
  updated+=results.filter(x=>x.status==="current").length;
 }
 return {requested:rs.length,attempted,updated,deferred:rs.length-updated};
}
