import {sql,type SQL} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows,asNumber,asDate,asJson} from "@/lib/db/rows";
import {evaluateLifecycle,type Point,type Context,type Finding} from "./model";
type R=Record<string,unknown>;
const ms=(v:unknown)=>asDate(v)?.getTime()??null;
const n=(v:unknown)=>asNumber(v);
const b=(v:unknown)=>v===true?true:v===false?false:null;
function rankPoint(r:R,prefix=""):Point|null{
 const at=ms(r[prefix+"at"]),mc=n(r[prefix+"mc"]);if(!at||mc==null||mc<=0)return null;
 return {at,mc,liq:n(r[prefix+"liq"]),holders:n(r[prefix+"holders"]),buyShare:n(r[prefix+"pressure"]),confidence:n(r[prefix+"confidence"]),venue:typeof r[prefix+"venue"]==="string"?String(r[prefix+"venue"]):null,bundler:n(r[prefix+"bundler"]),volume:n(r[prefix+"volume"]),source:"rank",revoked:b(r[prefix+"revoked"]),top:n(r[prefix+"top"]),insiders:n(r[prefix+"insiders"]),dev:n(r[prefix+"dev"]),wallets:null};
}
export const rankFields=sql.raw(`s.mint,s.id,s.observed_at at,s.mcap_usd mc,s.liq_usd liq,s.holder_count holders,s.buy_pressure pressure,s.confidence,s.metrics->>'exchange' venue,s.bundler_rate bundler,CASE WHEN jsonb_typeof(s.metrics->'volume1h')='number' THEN (s.metrics->>'volume1h')::float8 END volume,s.top10_rate top,s.insider_rate insiders,s.dev_hold_rate dev,CASE WHEN s.metrics->>'mintRenounced'='true' AND s.metrics->>'freezeRenounced'='true' THEN true WHEN s.metrics->>'mintRenounced'='false' OR s.metrics->>'freezeRenounced'='false' THEN false END revoked`);
// Bounded, indexed lookbacks. All features use only observations strictly earlier than the candidate.
export function rankQuery(base:SQL){return sql`
 WITH candidates AS MATERIALIZED (${base})
 SELECT c.*,t.first_seen_at,
 p.at prior_at,p.mc prior_mc,p.liq prior_liq,p.holders prior_holders,p.venue prior_venue,
 h.peak_mc,h.peak_holders,h.low_mc,
 (p.at>=t.first_seen_at AND p.venue IN ('pump','pumpfun','pump.fun','meteoradbc','meteora_virtual_curve','launchlab','raydium_launchlab','ray_launchpad')) curve_seen
 FROM candidates c JOIN tokens t USING(mint)
 LEFT JOIN LATERAL (SELECT s.observed_at at,s.mcap_usd mc,s.liq_usd liq,s.holder_count holders,s.metrics->>'exchange' venue FROM token_score_history s WHERE s.mint=c.mint AND s.source='rank' AND s.observed_at<c.at AND s.observed_at>=c.at-interval '30 minutes' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at) ORDER BY s.observed_at DESC,s.id DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL (SELECT max(s.mcap_usd) peak_mc,max(s.holder_count) peak_holders,min(s.mcap_usd) low_mc FROM token_score_history s WHERE s.mint=c.mint AND s.source='rank' AND s.observed_at >= c.at-interval '6 hours' AND s.observed_at<c.at AND s.metrics->>'exchange'=c.venue AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at)) h ON true
 ORDER BY c.at,c.id`;}
export const rankValid=sql`s.source='rank' AND s.mcap_usd>0 AND s.observed_at<=now() AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at)`;
function rankCtx(r:R):Context|null{
 const current=rankPoint(r);if(!current)return null;
 return {current,prior:rankPoint(r,"prior_"),priorPeak:n(r.peak_mc),peakHolders:n(r.peak_holders),priorLow:n(r.low_mc),firstSeen:ms(r.first_seen_at),curveSeen:r.curve_seen===true,lockAt:null,lockMc:null,lockConf:null};
}
export function directQuery(mint?:string){return sql`
 SELECT o.mint,o.observed_at at,o.checked_at,(o.receipt#>>'{fields,mc}')::float8 mc,(o.receipt#>>'{fields,liq}')::float8 liq,o.buys,o.sells,o.volume,o.pool,c.locked_at,c.entry_mcap_usd,c.entry_confidence,t.first_seen_at
 FROM keel_entry_observations o JOIN conf80_locks c USING(mint) JOIN tokens t USING(mint)
 WHERE o.observed_at BETWEEN c.locked_at AND c.locked_at+interval '10 minutes'
 AND o.checked_at>=o.observed_at AND o.checked_at<=now()
 AND o.receipt->>'status'='valid' AND o.receipt->>'source'='dexscreener' AND o.receipt->>'capOrigin'='dexscreener.marketCap' AND o.receipt->>'mint'=o.mint AND o.receipt->>'baseMint'=o.mint AND o.receipt->>'pool'=o.pool AND (o.receipt#>>'{fields,mc}')::float8>0
 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=o.mint AND q.observed_at=o.observed_at)
 ${mint?sql`AND o.mint=${mint}`:sql`AND o.checked_at>=now()-interval '45 minutes'`}
 ORDER BY o.observed_at LIMIT 250`;}
function directCtx(r:R):Context|null{
 const at=ms(r.at),mc=n(r.mc),buys=n(r.buys),sells=n(r.sells);if(at==null||mc==null||mc<=0)return null;
 const p:Point={at,mc,liq:n(r.liq),holders:null,buyShare:buys!=null&&sells!=null&&buys+sells>=10?buys/(buys+sells):null,confidence:n(r.entry_confidence),venue:String(r.pool),bundler:null,volume:n(r.volume),source:"direct",revoked:null,top:null,insiders:null,dev:null,wallets:null};
 return {current:p,prior:null,priorPeak:null,peakHolders:null,priorLow:null,firstSeen:ms(r.first_seen_at),curveSeen:false,lockAt:ms(r.locked_at),lockMc:n(r.entry_mcap_usd),lockConf:n(r.entry_confidence)};
}
export function findings(rows:R[],source:"rank"|"direct"){
 return rows.flatMap(r=>{const x=source==="rank"?rankCtx(r):directCtx(r);return x?evaluateLifecycle(x).map(e=>({...e,mint:String(r.mint)})):[]});
}
export async function runLifecycleResearch(db:AppDb,deadline:number){
 if(Date.now()+1500>=deadline)return {note:"partial deadline"};
 const rows=asRows<R>(await db.execute(rankQuery(sql`SELECT ${rankFields} FROM token_score_history s WHERE ${rankValid} AND s.observed_at>=now()-interval '45 minutes' ORDER BY s.observed_at DESC,s.id DESC LIMIT 300`)));
 const direct=asRows<R>(await db.execute(directQuery()));
 if(Date.now()+800>=deadline)return {note:"partial deadline"};
 const events=[...findings(rows,"rank"),...findings(direct,"direct")];
 if(!events.length)return {scanned:rows.length+direct.length,saved:0};
 const data=events.map(e=>({mint:e.mint,model:e.model,observed_at:new Date(e.at).toISOString(),mc:e.mc,score:e.score,facts:{...e,revision:"lifecycle-v1"}}));
 const ins=asRows(await db.execute(sql`INSERT INTO keel_lifecycle_research(mint,model,observed_at,mc,score,facts) SELECT mint,model,observed_at,mc,score,facts FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb) AS v(mint text,model text,observed_at timestamptz,mc float8,score int,facts jsonb) ON CONFLICT DO NOTHING RETURNING mint`));
 return {scanned:rows.length+direct.length,saved:ins.length};
}
export type Research = {events:(Finding&{journalAt:number|null;nextAt:number|null;nextMc:number|null;peak2h:number|null;low2h:number|null;samples2h:number})[];discovery:{at:number;mc:number}|null;rankCount:number;truncated:boolean;first:Point|null;earlyLow:Point|null;v2:{score:number;evidence:number;label:string;at:number;revision:string}|null;alert:{at:number;mc:number;score:number}|null;};
export async function loadLifecycleResearch(db:AppDb,mint:string):Promise<Research>{
 // Earliest history is necessary for the initial opportunity; recent journal entries cover later events.
 const [raw,direct,journal,v2,alerts,discovery]=await Promise.all([
 db.execute(rankQuery(sql`SELECT ${rankFields} FROM token_score_history s WHERE s.mint=${mint} AND ${rankValid} ORDER BY s.observed_at,s.id LIMIT 1200`)).then(asRows<R>),
 db.execute(directQuery(mint)).then(asRows<R>),
 db.execute(sql`SELECT model,observed_at,evaluated_at,facts FROM keel_lifecycle_research WHERE mint=${mint} ORDER BY observed_at DESC LIMIT 100`).then(asRows<R>),
 db.execute(sql`SELECT score,evidence,label,evaluated_at,coalesce(details->>'revision','2.0') revision FROM keel_confidence_v2 WHERE mint=${mint} ORDER BY bucket DESC LIMIT 1`).then(asRows<R>),
 db.execute(sql`SELECT surfaced_at,surfaced_mc,score FROM keel_entry_signals_v1 WHERE mint=${mint} ORDER BY surfaced_at LIMIT 1`).then(asRows<R>),
 db.execute(sql`SELECT first_seen_quote_at at,first_seen_mcap_usd mc FROM tokens WHERE mint=${mint} AND first_seen_quote_at IS NOT NULL AND first_seen_mcap_usd>0`).then(asRows<R>),
 ]);
 const rank=raw.map(r=>rankPoint(r)).filter((p):p is Point=>!!p);
 const generated=[...findings(raw,"rank"),...findings(direct,"direct")];
 const map=new Map<string,Finding&{journalAt:number|null}>();
 for(const e of generated)map.set(e.model+":"+e.at,{...e,journalAt:null});
 for(const j of journal){const e=asJson<Finding>(j.facts);if(e)map.set(e.model+":"+e.at,{...e,journalAt:ms(j.evaluated_at)});}
 const events=[...map.values()].sort((a,b)=>a.at-b.at);
 // Outcomes for rank observations use the same provider (venue may change on migration). Direct outcomes use the original pool.
 const dpoints=asRows<R>(await db.execute(sql`SELECT observed_at at,(receipt#>>'{fields,mc}')::float8 mc,pool FROM keel_entry_observations WHERE mint=${mint} AND receipt->>'source'='dexscreener' AND receipt->>'status'='valid' AND receipt->>'capOrigin'='dexscreener.marketCap' AND receipt->>'mint'=mint AND receipt->>'baseMint'=mint AND receipt->>'pool'=pool AND checked_at>=observed_at AND checked_at<=now() AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=keel_entry_observations.mint AND q.observed_at=keel_entry_observations.observed_at) ORDER BY observed_at LIMIT 1200`));
 const all=events.map(e=>{const subsequent=e.facts.current.source==="rank"?rank.filter(p=>p.at>e.at&&p.at<=e.at+7200000).map(p=>({at:p.at,mc:p.mc})):dpoints.filter(p=>p.pool===e.facts.current.venue&&ms(p.at)!>e.at&&ms(p.at)!<=e.at+7200000&&(n(p.mc)??0)>0).map(p=>({at:ms(p.at)!,mc:n(p.mc)!}));return {...e,nextAt:subsequent[0]?.at??null,nextMc:subsequent[0]?.mc??null,peak2h:subsequent.length?Math.max(e.mc,...subsequent.map(p=>p.mc)):null,low2h:subsequent.length?Math.min(e.mc,...subsequent.map(p=>p.mc)):null,samples2h:subsequent.length};});
 const first=rank[0]??null,early=rank.filter(p=>first&&p.at<first.at+6*3600000);let earlyLow=early.length?early.reduce((a,p)=>p.mc<a.mc?p:a):null;
 const v=v2[0],a=alerts[0];
 return {discovery:discovery[0]&&ms(discovery[0].at)?{at:ms(discovery[0].at)!,mc:n(discovery[0].mc)!}:null,events:all,rankCount:rank.length,truncated:raw.length>=1200,first,earlyLow,v2:v?{score:Number(v.score),evidence:Number(v.evidence),label:String(v.label),at:ms(v.evaluated_at)!,revision:String(v.revision)}:null,alert:a?{at:ms(a.surfaced_at)!,mc:Number(a.surfaced_mc),score:Number(a.score)}:null};
}
