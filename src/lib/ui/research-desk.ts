import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asDate,asJson,asNumber,asRows} from "@/lib/db/rows";
import {DIP_MCAP_PCT_FRESH,NEW_PEAK_PCT} from "@/lib/logic/lifecycle";
import {summarizeObservations,type RawCheck,type TokenAnchors} from "@/lib/ui/smart-observations";

const HOUR=3600000,MIN=60000;
export const RESEARCH_COHORT_CAP=150;
export const RESEARCH_CHECK_CAP=16;
export const RESEARCH_PAGE_SIZE=20;
export function researchPagination(total:number,requested:number){
 const pages=Math.max(1,Math.ceil(total/RESEARCH_PAGE_SIZE));
 const page=Math.min(pages,Math.max(1,Number.isFinite(requested)?Math.floor(requested):1));
 return {page,pages,start:(page-1)*RESEARCH_PAGE_SIZE,end:page*RESEARCH_PAGE_SIZE};
}
import {LABELS,type ObservationLabel} from "./observation-labels";
export {LABELS,type ObservationLabel} from "./observation-labels";
export type EvidenceState="recent"|"older"|"stale"|"unverified";
type LifeReceipt={stage:string|null;updatedAt:unknown;currentMc:unknown;waves:unknown;recoveries:unknown;endedAt:unknown;recoveryAt:unknown;deadAt:unknown};
type DeskRow={mint:string;symbol:string|null;name:string|null;image_url:string|null;first_seen_at:unknown;status:string|null;confidence:unknown;sniper_hold:boolean;sniper_promoted_at:unknown;discovery_source:string|null;locked_at:unknown;entry_confidence:unknown;entry_mcap_usd:unknown;
 life_stage:string|null;life_updated_at:unknown;life_current_mc:unknown;waves:unknown;recoveries:unknown;ended_at:unknown;recovery_at:unknown;dead_at:unknown;
 checks:unknown;quarantines:unknown};
const date=(x:unknown)=>asDate(x)?.getTime()??null;
const validDate=(x:unknown,now:number)=>{const n=date(x);return n!==null&&n>0&&n<=now?n:null};
const finitePositive=(x:unknown)=>{const n=asNumber(x);return n!==null&&n>0?n:null};
const count=(x:unknown)=>{const n=asNumber(x);return n!==null&&Number.isInteger(n)&&n>=0?n:null};
function latestEvent(x:unknown,anchors:TokenAnchors,lifeAt:number,now:number){const t=validDate(x,now);return t!==null&&t<=lifeAt&&(anchors.seenAt===null||t>=anchors.seenAt)?t:null}

export function describeResearchObservation(checks:RawCheck[],quarantines:{observed_at:unknown}[],life:LifeReceipt,anchors:TokenAnchors,now:number){
 const summary=summarizeObservations(checks.slice(0,RESEARCH_CHECK_CAP),quarantines,null,null,anchors,now);
 const laneConflict=summary.issue?.startsWith("Latest check used an older")===true;
 const latest=laneConflict?null:summary.latest;
 const age=latest?now-latest.observed:null;
 const evidence:EvidenceState=age===null?"unverified":age<=15*MIN?"recent":age<=HOUR?"older":"stale";
 const lifeAt=validDate(life.updatedAt,now),lifeMc=finitePositive(life.currentMc);
 // Lifecycle is an operational receipt, not a guarantee it consumed the latest quote.
 // Use stage only when the last lifecycle write is recent, followed the quote and retained the same cap.
 const matchedLife=!!latest&&lifeAt!==null&&now-lifeAt<=HOUR&&lifeAt>=latest.received&&lifeMc===latest.mc;
 const waves=count(life.waves),recoveries=count(life.recoveries);
 const recoveryAt=lifeAt!==null?latestEvent(life.recoveryAt,anchors,lifeAt,now):null;
 const deadAt=lifeAt!==null?latestEvent(life.deadAt,anchors,lifeAt,now):null;
 const endedAt=lifeAt!==null?latestEvent(life.endedAt,anchors,lifeAt,now):null;
 const comparison=evidence==="recent"?summary.comparison:null,move=comparison?.mcChange??null;
 const sampledPeak=comparison&&comparison.count>=2?comparison.peak.mc:null;
 const sampledDrawdown=comparison&&comparison.count>=2&&comparison.drawdown!==null?Math.max(0,-comparison.drawdown):null;
 let label:ObservationLabel="Unverified",reason="No recent comparable direct market-cap receipt; current condition is unknown.";
 if(evidence==="recent"){
   reason="Recent quote observed, but no matching dated lifecycle state or directional comparison.";
   if(matchedLife&&life.stage==="dead"&&endedAt!==null&&deadAt!==null&&deadAt===endedAt&&(anchors.lockAt===null||deadAt>=anchors.lockAt)&&!(recoveryAt!==null&&recoveryAt>deadAt)){
     label="Failed";reason="Recorded adverse lifecycle event still matches the recent quote. Not a permanent outcome or a forecast.";
   }else if(matchedLife&&life.stage==="cooling"&&move!==null&&move>=NEW_PEAK_PCT){
     label="Reclaim watch";reason="Cooling lifecycle and a recorded ≥15% same-pool bounce; a recovery is not yet recorded for this state.";
   }else if(matchedLife&&life.stage==="survived_dip"&&recoveries!==null&&recoveries>0&&recoveryAt!==null&&(deadAt===null||recoveryAt>deadAt)){
     label="Reclaim observed";reason="A dated lifecycle recovery is recorded. Recovery can be a bounce, not necessarily full reclaim of a prior high.";
   }else if(move!==null&&move>=NEW_PEAK_PCT){
     label="Expansion observed";reason="Recent comparable market cap rose ≥15% versus the preceding same-pool receipt. No cause or future upside inferred.";
   }else if((matchedLife&&life.stage==="cooling")||(move!==null&&move<=-DIP_MCAP_PCT_FRESH)){
     label="Cooling";reason=matchedLife&&life.stage==="cooling"?"Recent matching lifecycle records a cooling state.":"Recent same-pool market cap fell ≥20% between comparable receipts.";
   }else if(matchedLife&&life.stage==="active"){
     label="Holding";reason="Recent quote matches the active lifecycle state; not evidence that wallets are holding.";
   }else if(matchedLife&&life.stage==="watching"){
     label="Building";reason="Recent quote matches the watching lifecycle state; no expansion or entry inferred.";
   }
 }
 // A failed stage with missing dated adverse evidence remains unverified, never silently changed to a positive state.
 if(matchedLife&&life.stage==="dead"&&label!=="Failed"){label="Unverified";reason="Recorded dead stage lacks a matching dated adverse event; current condition withheld."}
 return {label,reason,evidence,quote:latest,move,sampledPeak,sampledDrawdown,comparisonCount:comparison?.count??0,lifeAt,lifeStage:life.stage,matchedLife,waves,recoveries,recoveryAt,deadAt,
  checkCount:Math.min(checks.length,RESEARCH_CHECK_CAP),checkCapped:checks.length>RESEARCH_CHECK_CAP,quarantineCapped:summary.quarantineTruncated,comparisonIssue:summary.issue};
}
export type ResearchObservation=ReturnType<typeof describeResearchObservation>;
export type ResearchItem={mint:string;symbol:string;name:string|null;image:string|null;firstSeenAt:number|null;status:string|null;confidence:number|null;held:boolean;released:boolean;source:string|null;lockedAt:number|null;lockConfidence:number|null;lockMc:number|null;observation:ResearchObservation};
function rowItem(r:DeskRow,now:number):ResearchItem{
 const anchors={seenAt:validDate(r.first_seen_at,now),lockAt:validDate(r.locked_at,now),lockMc:finitePositive(r.entry_mcap_usd)};
 const life={stage:r.life_stage,updatedAt:r.life_updated_at,currentMc:r.life_current_mc,waves:r.waves,recoveries:r.recoveries,endedAt:r.ended_at,recoveryAt:r.recovery_at,deadAt:r.dead_at};
 return {mint:r.mint,symbol:r.symbol||r.mint.slice(0,6),name:r.name,image:r.image_url,firstSeenAt:anchors.seenAt,status:r.status,confidence:asNumber(r.confidence),held:r.sniper_hold===true,released:validDate(r.sniper_promoted_at,now)!==null,source:r.discovery_source,lockedAt:anchors.lockAt,lockConfidence:asNumber(r.entry_confidence),lockMc:anchors.lockMc,
 observation:describeResearchObservation(Array.isArray(asJson(r.checks))?asJson<RawCheck[]>(r.checks)!:[],Array.isArray(asJson(r.quarantines))?asJson<{observed_at:unknown}[]>(r.quarantines)!:[],life,anchors,now)};
}
async function loadResearchRows(db:AppDb,mint:string|null,now:number,requested?:readonly string[]){
 const at=new Date(now).toISOString(),cohortSince=new Date(now-7*86400000).toISOString(),checkSince=new Date(now-72*HOUR).toISOString();
 // Newest observed universe, separate from Live eligibility. Bound before all receipt joins.
 const cohort=requested?sql`WHERE t.mint IN (${sql.join(requested.map(m=>sql`${m}`),sql`,`)}) LIMIT ${requested.length}`:mint?sql`WHERE t.mint=${mint} LIMIT 1`:sql`WHERE t.first_seen_at BETWEEN ${cohortSince}::timestamptz AND ${at}::timestamptz ORDER BY t.first_seen_at DESC,t.mint LIMIT ${RESEARCH_COHORT_CAP+1}`;
 const cap=requested?.length??(mint?1:RESEARCH_COHORT_CAP);
 const rows=asRows<DeskRow>(await db.execute(sql`
  WITH candidates AS MATERIALIZED (SELECT t.mint,t.symbol,t.name,t.image_url,t.first_seen_at,t.status,t.confidence,t.sniper_hold,t.sniper_promoted_at,t.discovery_source FROM tokens t ${cohort}),
  sample AS MATERIALIZED (SELECT * FROM candidates ORDER BY first_seen_at DESC NULLS LAST,mint LIMIT ${cap})
  SELECT t.*,c.locked_at,c.entry_confidence,c.entry_mcap_usd,l.stage AS life_stage,l.updated_at AS life_updated_at,
   coalesce(l.memory->>'currentMcap',l.memory->'cursor'->>'lastMcap') AS life_current_mc,l.wave_count AS waves,l.dip_recoveries AS recoveries,l.ended_at,
   ml.recovery_at,ml.dead_at,checks.data AS checks,quarantine.data AS quarantines,
   (SELECT count(*)>${cap} FROM candidates) AS cohort_capped
  FROM sample t LEFT JOIN conf80_locks c ON c.mint=t.mint LEFT JOIN token_lifecycle l ON l.mint=t.mint
  LEFT JOIN LATERAL(
    SELECT max(value->>'at') FILTER(WHERE value->>'kind'='recovery') AS recovery_at,
           max(value->>'at') FILTER(WHERE value->>'kind'='dead') AS dead_at
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.memory->'milestones')='array' THEN CASE WHEN jsonb_array_length(l.memory->'milestones')<=500 THEN l.memory->'milestones' ELSE '[]'::jsonb END ELSE '[]'::jsonb END)
  ) ml ON true
  LEFT JOIN LATERAL(
    SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY checked_at DESC,id DESC),'[]'::jsonb) data FROM (
      SELECT id,stage,checked_at,passed,snap->>'observedAt' AS observed_at,snap->>'priceObservedAt' AS price_at,coalesce(snap ? 'priceObservedAt',false) AS price_clock_present,
       snap->>'source' AS source,snap->>'capOrigin' AS cap_origin,snap->>'poolAddress' AS pool,snap->>'dexId' AS dex,snap->>'priceUsd' AS price,snap->>'mcapUsd' AS mc,snap->>'liqUsd' AS liq,snap->>'volH1' AS vol60,snap->>'migrated' AS migrated
      FROM (SELECT id,stage,checked_at,passed,coalesce(payload->'snap',payload) AS snap FROM token_checks WHERE mint=t.mint AND checked_at BETWEEN ${checkSince}::timestamptz AND ${at}::timestamptz ORDER BY checked_at DESC,id DESC LIMIT ${RESEARCH_CHECK_CAP+1}) recent
    ) q
  ) checks ON true
  LEFT JOIN LATERAL(SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY observed_at DESC),'[]'::jsonb) data FROM (
    SELECT observed_at FROM market_quote_quarantine WHERE mint=t.mint AND observed_at BETWEEN ${checkSince}::timestamptz AND ${at}::timestamptz ORDER BY observed_at DESC,source LIMIT 101
  ) q) quarantine ON true
  ORDER BY t.first_seen_at DESC NULLS LAST,t.mint LIMIT ${cap}`)) as (DeskRow&{cohort_capped:boolean})[];
 return {items:rows.map(r=>rowItem(r,now)),capped:rows[0]?.cohort_capped===true,asOf:now};
}
export function loadResearchDesk(db:AppDb,now=Date.now()){return loadResearchRows(db,null,now)}
export async function loadResearchToken(db:AppDb,mint:string,now=Date.now()){return (await loadResearchRows(db,mint,now)).items[0]??null}
export async function loadResearchItemsForMints(db:AppDb,mints:readonly string[],now=Date.now()){
 const unique=[...new Set(mints)];if(unique.length>224)throw Error("Research observation batch exceeds 224 exact mints");if(!unique.length)return new Map<string,ResearchItem>();const rows=await loadResearchRows(db,null,now,unique);return new Map(rows.items.map(r=>[r.mint,r]));
}

export const FILTERS={
 confidence:[["any","Any"],["80","80+"],["85","85+"],["90","90+"]],
 engine:[["any","Any"],["locked","Recorded lock"],["unlocked","No recorded lock"],["held","Prior hold"]],
 label:[["any","Any"],...LABELS.map(x=>[x,x])],
 freshness:[["any","Any"],["recent","Recent ≤15m"],["older","Older 15–60m"],["stale","Stale >60m"],["unverified","Unverified"]],
 cap:[["any","Any"],["small","Below $25K"],["medium","$25K–<$100K"],["large","$100K+"],["unknown","Unknown / not recent"]],
 liquidity:[["any","Any"],["below","Below $8,500"],["above","At / above $8,500"],["unknown","Unknown / not recent"]],
 move:[["any","Any"],["up","Observed gain ≥15%"],["down","Observed fall ≥20%"],["unknown","Not comparable"]],
 peak:[["any","Any"],["25","Sample peak ≥$25K"],["100","Sample peak ≥$100K"],["unknown","Not comparable"]],
 drawdown:[["any","Any"],["low","Sample drawdown <25%"],["high","Sample drawdown ≥25%"],["unknown","Not comparable"]]
} as const;
export type FilterKey=keyof typeof FILTERS;
export const FILTER_TITLES:Record<FilterKey,string>={confidence:"Current confidence",engine:"Engine record",label:"Observed condition",freshness:"Quote freshness",cap:"Recent direct cap",liquidity:"Recent direct liquidity",move:"Same-pool move",peak:"Sampled peak cap",drawdown:"Sampled drawdown"};
export type ResearchFilters=Record<FilterKey,string>&{q:string;sort:"newest"|"confidence"|"cap"|"move"|"drawdown"};
export function researchFilters(sp:Record<string,unknown>):ResearchFilters{
 const f=Object.fromEntries(Object.keys(FILTERS).map(k=>{const key=k as FilterKey;return [k,FILTERS[key].some(x=>x[0]===sp[k])?sp[k]:"any"]})) as Record<FilterKey,string>;
 const sort=typeof sp.sort==="string"&&["confidence","cap","move","drawdown"].includes(sp.sort)?sp.sort as ResearchFilters["sort"]:"newest";
 return {...f,q:typeof sp.q==="string"?sp.q.trim().slice(0,100):"",sort};
}
export function selectResearch(items:ResearchItem[],f:ResearchFilters){
 const selected=items.filter(t=>{
  const o=t.observation,mc=o.evidence==="recent"?o.quote?.mc??null:null,liq=o.evidence==="recent"?o.quote?.liq??null:null;
  if(f.q&&!([t.symbol,t.name??"",t.mint].some(s=>s.toLowerCase().includes(f.q.toLowerCase()))))return false;
  if(f.confidence!=="any"&&(t.confidence===null||t.confidence<Number(f.confidence)))return false;
  if(f.engine==="locked"&&t.lockedAt===null||f.engine==="unlocked"&&t.lockedAt!==null||f.engine==="held"&&!t.held)return false;
  if(f.label!=="any"&&o.label!==f.label||f.freshness!=="any"&&o.evidence!==f.freshness)return false;
  if(f.cap==="small"&&!(mc!==null&&mc<25000)||f.cap==="medium"&&!(mc!==null&&mc>=25000&&mc<100000)||f.cap==="large"&&!(mc!==null&&mc>=100000)||f.cap==="unknown"&&mc!==null)return false;
  if(f.liquidity==="below"&&!(liq!==null&&liq<8500)||f.liquidity==="above"&&!(liq!==null&&liq>=8500)||f.liquidity==="unknown"&&liq!==null)return false;
  if(f.move==="up"&&!(o.move!==null&&o.move>=NEW_PEAK_PCT)||f.move==="down"&&!(o.move!==null&&o.move<=-DIP_MCAP_PCT_FRESH)||f.move==="unknown"&&o.move!==null)return false;
  if(f.peak==="25"&&!(o.sampledPeak!==null&&o.sampledPeak>=25000)||f.peak==="100"&&!(o.sampledPeak!==null&&o.sampledPeak>=100000)||f.peak==="unknown"&&o.sampledPeak!==null)return false;
  if(f.drawdown==="low"&&!(o.sampledDrawdown!==null&&o.sampledDrawdown<25)||f.drawdown==="high"&&!(o.sampledDrawdown!==null&&o.sampledDrawdown>=25)||f.drawdown==="unknown"&&o.sampledDrawdown!==null)return false;
  return true;
 });
 const value=(t:ResearchItem)=>f.sort==="confidence"?t.confidence:f.sort==="cap"?(t.observation.evidence==="recent"?t.observation.quote?.mc??null:null):f.sort==="move"?t.observation.move:f.sort==="drawdown"?t.observation.sampledDrawdown:t.firstSeenAt;
 return selected.sort((a,b)=>{const av=value(a),bv=value(b);return av===null&&bv!==null?1:av!==null&&bv===null?-1:av!==null&&bv!==null&&av!==bv?bv-av:(b.firstSeenAt??0)-(a.firstSeenAt??0)||a.mint.localeCompare(b.mint)});
}
