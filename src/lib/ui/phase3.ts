import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db/index";
import {asRows,asNumber,asDate} from "@/lib/db/rows";
export const PAGE_SIZE=24;
export const GAP_START="2026-12-30T11:46:00Z", GAP_END="2026-12-31T07:30:00Z";
export function pageOf(v:unknown){const n=Number(v);return Number.isSafeInteger(n)?Math.min(100,Math.max(1,n)):1}
export function statusLabel(status:string, locked:unknown){
  if(status==="rejected_junk")return {label:"REJECT",reason:"Recorded pipeline rejection"};
  if(locked)return {label:"WATCH",reason:"Recorded confidence lock; research label not validated"};
  return {label:"WATCH",reason:"Observed token; not an entry recommendation"};
}
export function wilson(k:number,n:number){if(!n)return null;const p=k/n,z=1.95996398454,d=1+z*z/n,m=(p+z*z/(2*n))/d,h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return [Math.max(0,m-h),Math.min(1,m+h)] as const}
export type HeldRow={mint:string;symbol:string|null;name?:string|null;image_url?:string|null;first_seen_at:unknown;sniper_hold_at:unknown;sniper_hold_checked_at:unknown;sniper_hold_mcap_usd:unknown};
export async function loadHeld(db:AppDb,page:number){const rows=asRows<HeldRow>(await db.execute(sql`SELECT mint,symbol,name,image_url,first_seen_at,sniper_hold_at,sniper_hold_checked_at,sniper_hold_mcap_usd FROM tokens WHERE sniper_hold ORDER BY sniper_hold_checked_at ASC NULLS FIRST,sniper_hold_at ASC NULLS FIRST,mint LIMIT ${PAGE_SIZE+1} OFFSET ${(page-1)*PAGE_SIZE}`));return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}}
export type FomoRow={mint:string;symbol:string|null;name?:string|null;image_url?:string|null;fetched_at:unknown;status:string|null};
export type FomoResearchRow={mint:string;symbol:string|null;name?:string|null;image_url?:string|null;status:string;last_attempt_at:unknown;last_success_at:unknown;thesis_count:unknown;newest_thesis_at:unknown};
function boundedPage<T>(rows:T[]){return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}}
export async function loadFomoFeed(db:AppDb,page:number,now=Date.now()){
 const offset=(pageOf(page)-1)*PAGE_SIZE,at=new Date(now).toISOString(),cacheSince=new Date(now-7*86400000).toISOString(),watchSince=new Date(now-86400000).toISOString();
 // Two different retained datasets. Keep page counts separate: the same mint can be in both.
 const [cache,research]=await Promise.all([
  db.execute(sql`SELECT CASE WHEN f.mint LIKE 'thesis2:%' THEN substr(f.mint,9) ELSE f.mint END mint,t.symbol,t.name,t.image_url,f.fetched_at,t.status FROM fomo_cache f LEFT JOIN tokens t ON t.mint=CASE WHEN f.mint LIKE 'thesis2:%' THEN substr(f.mint,9) ELSE f.mint END WHERE f.fetched_at BETWEEN ${cacheSince}::timestamptz AND ${at}::timestamptz ORDER BY f.fetched_at DESC,f.mint LIMIT ${PAGE_SIZE+1} OFFSET ${offset}`).then(r=>boundedPage(asRows<FomoRow>(r))).catch(()=>null),
  db.execute(sql`SELECT w.mint,t.symbol,t.name,t.image_url,w.status,w.last_attempt_at,w.last_success_at,w.thesis_count,w.newest_thesis_at FROM keel_research_watch w JOIN tokens t USING(mint)
    WHERE w.last_attempt_at BETWEEN ${watchSince}::timestamptz AND ${at}::timestamptz
    ORDER BY w.last_attempt_at DESC,w.mint LIMIT ${PAGE_SIZE+1} OFFSET ${offset}`).then(r=>boundedPage(asRows<FomoResearchRow>(r))).catch(()=>null)
 ]);
 return {cache,research,asOf:at,more:!!(cache?.more||research?.more)};
}
export type WalletRow={address:string;label:string;enabled:boolean;poll_tier:string;resume_before:string|null;last_polled_at:unknown;last_ingest_at:unknown};
export async function loadWallets(db:AppDb,page:number,q:string){
 const needle=q.trim().slice(0,100).replace(/[\\%_]/g,"\\$&");
 const rows=asRows<WalletRow>(await db.execute(sql`SELECT address,label,enabled,poll_tier,resume_before,last_polled_at,last_ingest_at FROM wallets WHERE ${needle}='' OR label ILIKE ${"%"+needle+"%"} OR address=${q} ORDER BY CASE WHEN enabled AND poll_tier='primary' THEN 0 WHEN enabled AND poll_tier='secondary' THEN 1 WHEN enabled THEN 2 ELSE 3 END,label,address LIMIT ${PAGE_SIZE+1} OFFSET ${(page-1)*PAGE_SIZE}`));return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}
}
export async function loadWalletPollCounts(db:AppDb){
 const rows=asRows<{primary:number;secondary:number;reserve:number;disabled:number}>(await db.execute(sql`SELECT
 count(*) FILTER(WHERE enabled AND poll_tier='primary')::int AS primary,
 count(*) FILTER(WHERE enabled AND poll_tier='secondary')::int AS secondary,
 count(*) FILTER(WHERE enabled AND poll_tier='reserve')::int AS reserve,
 count(*) FILTER(WHERE NOT enabled)::int AS disabled FROM wallets`));
 return rows[0]??null;
}
export type ActivityRow={mint:string;symbol:string|null;name?:string|null;image_url?:string|null;block_time:unknown;ingested_at:unknown};
export async function loadWalletActivity(db:AppDb,address:string){return asRows<ActivityRow>(await db.execute(sql`SELECT r.mint,t.symbol,t.name,t.image_url,r.block_time,r.ingested_at FROM raw_events r LEFT JOIN tokens t ON t.mint=r.mint WHERE r.wallet=${address} AND r.mint IS NOT NULL AND r.side='buy' AND r.err=false AND r.block_time>=now()-interval '7 days' ORDER BY r.block_time DESC,r.signature LIMIT 25`))}
export type OutcomeRow={mint:string;symbol:string|null;name?:string|null;image_url?:string|null;locked_at:unknown;entry_confidence:unknown;entry_price_usd:unknown;entry_liq_usd:unknown;hit_2x_at:unknown;last_updated_at:unknown;audit_flagged:boolean|null;audit_flag_codes:string|null};
export async function loadOutcomes(db:AppDb,now=Date.now()){
 const from=new Date(now-30*86400000).toISOString(),mature=new Date(now-72*3600000).toISOString();
 return asRows<OutcomeRow>(await db.execute(sql`WITH cohort AS MATERIALIZED (
 SELECT mint,symbol,locked_at,entry_confidence,entry_price_usd,entry_liq_usd,hit_2x_at,last_updated_at FROM conf80_locks
 WHERE locked_at>=${from}::timestamptz AND locked_at<${mature}::timestamptz
 AND (locked_at+interval '72 hours'<${GAP_START}::timestamptz OR locked_at>=${GAP_END}::timestamptz)
 ORDER BY locked_at DESC,mint LIMIT 2001)
 SELECT c.*,t.name,t.image_url,a.flag_codes IS NOT NULL AS audit_flagged,a.flag_codes AS audit_flag_codes
 FROM cohort c LEFT JOIN tokens t USING(mint) LEFT JOIN LATERAL(
   SELECT string_agg(f.flag_code,', ' ORDER BY f.flag_code) AS flag_codes FROM (
     SELECT DISTINCT flag_code FROM conf80_lock_audit_flags
     WHERE mint=c.mint AND locked_at=c.locked_at ORDER BY flag_code LIMIT 8
   ) f
 ) a ON true ORDER BY c.locked_at DESC,c.mint LIMIT 2001`))
}
export function summarizeOutcomes(rows:OutcomeRow[]){
 // Retained peak may be later than 72h; no negative inference from missing or late observation.
 let observed=0,unknown=0,excludedAudit=0,excludedUnknown=0,n=0;for(const r of rows){
 if(r.audit_flagged===true){excludedAudit++;continue;}
 if(r.audit_flagged!==false){excludedUnknown++;continue;}
 n++;const a=asDate(r.locked_at),b=asDate(r.hit_2x_at),liq=asNumber(r.entry_liq_usd);
 if(a&&b&&b>=a&&b.getTime()-a.getTime()<=72*3600000&&liq!==null&&liq>=8500&&(asNumber(r.entry_price_usd)??0)>0)observed++;else unknown++;}
 return {observed,unknown,n,cohortN:rows.length,excludedAudit,excludedUnknown,ci:wilson(observed,n)};
}
export type HealthRow={route:string;started_at:unknown;finished_at:unknown};
export const EXPECTED_RECEIPT_MIN:Readonly<Record<string,number>>={poll:5,parse:2,cycle:1,"post-poll":2,omega:10,recheck:15,gains:15,"pro-alerts":10,"buyer-quality":10,archive:360,"research-ai":60};
const RECEIPT_CAP=100, MINUTE=60000, DAY=86400000;
export type ReceiptState={tone:"watch"|"reject";text:string};
export function describeReceipt(route:string,row:HealthRow|undefined,now:number,available=true):ReceiptState{
 if(!available)return {tone:"watch",text:"Receipt lookup failed · outcome unknown"};
 if(!row)return {tone:"watch",text:"No stored receipt · outcome unknown"};
 const start=asDate(row.started_at)?.getTime()??null,finish=asDate(row.finished_at)?.getTime()??null;
 if((row.started_at!=null&&start===null)||(row.finished_at!=null&&finish===null)||(start!==null&&(start<=0||start>now))||(finish!==null&&(finish<=0||finish>now)))return {tone:"reject",text:"Clock error · outcome unknown"};
 if(start===null)return {tone:"watch",text:"Start clock missing · outcome unknown"};
 const expected=EXPECTED_RECEIPT_MIN[route],grace=expected?Math.max(3*expected,10)*MINUTE:null;
 if(finish===null||start>finish)return {tone:grace!==null&&now-start>grace?"reject":"watch",text:grace!==null&&now-start>grace?"Started; completion overdue · running or interrupted":"Started · running or interrupted"};
 if(grace!==null&&now-finish>grace)return {tone:"reject",text:"Receipt overdue · outcome unknown"};
 return {tone:"watch",text:expected?"Completion receipt recorded · outcome unknown":"Receipt recorded · cadence and outcome unknown"};
}
export function receiptRows(rows:HealthRow[]|null,now:number){
 const known=new Map((rows??[]).slice(0,RECEIPT_CAP).map(r=>[r.route,r]));
 const keys=[...new Set([...Object.keys(EXPECTED_RECEIPT_MIN),...known.keys()])];
 return keys.map(route=>({route,started_at:known.get(route)?.started_at??null,finished_at:known.get(route)?.finished_at??null,state:describeReceipt(route,known.get(route),now,rows!==null)}));
}
type DueJobRow={run_after:unknown};
export function summarizeDueSample(rows:DueJobRow[]|null,now:number){
 if(rows===null)return null;
 const clocks=rows.map(r=>asDate(r.run_after)?.getTime()??null);
 if(clocks.some(t=>t===null||t<=0||t>now||t<now-30*DAY))return null;
 const valid=clocks as number[];
 const n=Math.min(valid.length,RECEIPT_CAP),capped=valid.length>RECEIPT_CAP;
 return {n,capped,oldest:valid.length?new Date(Math.min(...valid)):null};
}
type FlowRow={status:string;type:string;n:number};
type ProviderRow={provider:string;n:number;errors:number;unknown:number;latest:unknown};
type FreshnessRow={raw:unknown;token:unknown;lock:unknown};
export async function loadHealth(db:AppDb,now=Date.now()){
 const at=new Date(now).toISOString(),day=new Date(now-DAY).toISOString(),dueSince=new Date(now-30*DAY).toISOString(),hour=new Date(now-60*MINUTE).toISOString();
 const read=async<T>(q:Parameters<AppDb["execute"]>[0])=>{try{return asRows<T>(await db.execute(q));}catch{return null;}};
 const due=(status:"pending"|"running")=>read<DueJobRow>(sql`SELECT run_after FROM pipeline_jobs WHERE status=${status} AND run_after BETWEEN ${dueSince}::timestamptz AND ${at}::timestamptz ORDER BY run_after LIMIT ${RECEIPT_CAP+1}`);
 const [runs,flow,pending,running,provider,data]=await Promise.all([
  read<HealthRow>(sql`SELECT route,started_at,finished_at FROM pipeline_runs ORDER BY CASE WHEN route IN (${sql.join(Object.keys(EXPECTED_RECEIPT_MIN).map(route=>sql`${route}`),sql`, `)}) THEN 0 ELSE 1 END,route LIMIT ${RECEIPT_CAP+1}`),
  read<FlowRow>(sql`SELECT status,type,count(*)::int AS n FROM pipeline_jobs WHERE created_at BETWEEN ${day}::timestamptz AND ${at}::timestamptz GROUP BY status,type ORDER BY status,type LIMIT ${RECEIPT_CAP+1}`),
  due("pending"),due("running"),
  read<ProviderRow>(sql`SELECT provider,count(*)::int AS n,count(*) FILTER(WHERE status BETWEEN 400 AND 599)::int AS errors,count(*) FILTER(WHERE status IS NULL OR status<100 OR status>599)::int AS unknown,max(created_at) AS latest FROM provider_calls WHERE created_at BETWEEN ${hour}::timestamptz AND ${at}::timestamptz GROUP BY provider ORDER BY provider LIMIT ${RECEIPT_CAP+1}`),
  read<FreshnessRow>(sql`SELECT (SELECT max(ingested_at) FROM raw_events WHERE ingested_at BETWEEN ${day}::timestamptz AND ${at}::timestamptz) AS raw,(SELECT max(first_seen_at) FROM tokens WHERE first_seen_at BETWEEN ${day}::timestamptz AND ${at}::timestamptz) AS token,(SELECT max(locked_at) FROM conf80_locks WHERE locked_at BETWEEN ${day}::timestamptz AND ${at}::timestamptz) AS lock LIMIT 1`)
 ]);
 return {asOf:now,runs:receiptRows(runs,now),runsCapped:(runs?.length??0)>RECEIPT_CAP,queue:flow===null?null:flow.slice(0,RECEIPT_CAP),flowCapped:(flow?.length??0)>RECEIPT_CAP,pending:summarizeDueSample(pending,now),running:summarizeDueSample(running,now),provider:provider===null?null:provider.slice(0,RECEIPT_CAP),providerCapped:(provider?.length??0)>RECEIPT_CAP,data:data?.[0]??null};
}
