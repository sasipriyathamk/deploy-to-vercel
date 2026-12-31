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
export type HeldRow={mint:string;symbol:string|null;first_seen_at:unknown;sniper_hold_at:unknown;sniper_hold_checked_at:unknown;sniper_hold_mcap_usd:unknown};
export async function loadHeld(db:AppDb,page:number){const rows=asRows<HeldRow>(await db.execute(sql`SELECT mint,symbol,first_seen_at,sniper_hold_at,sniper_hold_checked_at,sniper_hold_mcap_usd FROM tokens WHERE sniper_hold ORDER BY sniper_hold_checked_at ASC NULLS FIRST,sniper_hold_at ASC NULLS FIRST,mint LIMIT ${PAGE_SIZE+1} OFFSET ${(page-1)*PAGE_SIZE}`));return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}}
export type FomoRow={mint:string;symbol:string|null;fetched_at:unknown;status:string|null};
export type FomoResearchRow={mint:string;symbol:string|null;status:string;last_attempt_at:unknown;last_success_at:unknown;thesis_count:unknown;newest_thesis_at:unknown};
function boundedPage<T>(rows:T[]){return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}}
export async function loadFomoFeed(db:AppDb,page:number,now=Date.now()){
 const offset=(pageOf(page)-1)*PAGE_SIZE,at=new Date(now).toISOString(),cacheSince=new Date(now-7*86400000).toISOString(),watchSince=new Date(now-86400000).toISOString();
 // Two different retained datasets. Keep page counts separate: the same mint can be in both.
 const [cache,research]=await Promise.all([
  db.execute(sql`SELECT f.mint,t.symbol,f.fetched_at,t.status FROM fomo_cache f LEFT JOIN tokens t ON t.mint=f.mint WHERE f.fetched_at BETWEEN ${cacheSince}::timestamptz AND ${at}::timestamptz ORDER BY f.fetched_at DESC,f.mint LIMIT ${PAGE_SIZE+1} OFFSET ${offset}`).then(r=>boundedPage(asRows<FomoRow>(r))).catch(()=>null),
  db.execute(sql`SELECT w.mint,t.symbol,w.status,w.last_attempt_at,w.last_success_at,w.thesis_count,w.newest_thesis_at FROM keel_research_watch w JOIN tokens t USING(mint)
    WHERE w.enrolled_at BETWEEN ${watchSince}::timestamptz AND ${at}::timestamptz AND w.last_attempt_at BETWEEN ${watchSince}::timestamptz AND ${at}::timestamptz
    ORDER BY w.last_attempt_at DESC,w.mint LIMIT ${PAGE_SIZE+1} OFFSET ${offset}`).then(r=>boundedPage(asRows<FomoResearchRow>(r))).catch(()=>null)
 ]);
 return {cache,research,asOf:at,more:!!(cache?.more||research?.more)};
}
export type WalletRow={address:string;label:string;enabled:boolean;last_polled_at:unknown;last_ingest_at:unknown};
export async function loadWallets(db:AppDb,page:number,q:string){
 const needle=q.trim().slice(0,100).replace(/[\\%_]/g,"\\$&");
 const rows=asRows<WalletRow>(await db.execute(sql`SELECT address,label,enabled,last_polled_at,last_ingest_at FROM wallets WHERE ${needle}='' OR label ILIKE ${"%"+needle+"%"} OR address=${q} ORDER BY label,address LIMIT ${PAGE_SIZE+1} OFFSET ${(page-1)*PAGE_SIZE}`));return {rows:rows.slice(0,PAGE_SIZE),more:rows.length>PAGE_SIZE}
}
export type ActivityRow={mint:string;symbol:string|null;block_time:unknown;ingested_at:unknown};
export async function loadWalletActivity(db:AppDb,address:string){return asRows<ActivityRow>(await db.execute(sql`SELECT r.mint,t.symbol,r.block_time,r.ingested_at FROM raw_events r LEFT JOIN tokens t ON t.mint=r.mint WHERE r.wallet=${address} AND r.mint IS NOT NULL AND r.side='buy' AND r.err=false AND r.block_time>=now()-interval '7 days' ORDER BY r.block_time DESC,r.signature LIMIT 25`))}
export type OutcomeRow={mint:string;symbol:string|null;locked_at:unknown;entry_confidence:unknown;entry_price_usd:unknown;entry_liq_usd:unknown;hit_2x_at:unknown;last_updated_at:unknown;audit_flagged:boolean|null;audit_flag_codes:string|null};
export async function loadOutcomes(db:AppDb,now=Date.now()){
 const from=new Date(now-30*86400000).toISOString(),mature=new Date(now-72*3600000).toISOString();
 return asRows<OutcomeRow>(await db.execute(sql`WITH cohort AS MATERIALIZED (
 SELECT mint,symbol,locked_at,entry_confidence,entry_price_usd,entry_liq_usd,hit_2x_at,last_updated_at FROM conf80_locks
 WHERE locked_at>=${from}::timestamptz AND locked_at<${mature}::timestamptz
 AND (locked_at+interval '72 hours'<${GAP_START}::timestamptz OR locked_at>=${GAP_END}::timestamptz)
 ORDER BY locked_at DESC,mint LIMIT 2001)
 SELECT c.*,a.flag_codes IS NOT NULL AS audit_flagged,a.flag_codes AS audit_flag_codes
 FROM cohort c LEFT JOIN LATERAL(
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
export async function loadHealth(db:AppDb){
 const [runs,queue,provider,data]=await Promise.all([
 db.execute(sql`SELECT route,started_at,finished_at FROM pipeline_runs ORDER BY route LIMIT 100`),
 db.execute(sql`SELECT status,type,count(*)::int AS n FROM pipeline_jobs WHERE created_at>=now()-interval '24 hours' GROUP BY status,type ORDER BY status,type LIMIT 100`),
 db.execute(sql`SELECT provider,count(*)::int AS n,count(*) FILTER(WHERE status>=400)::int AS errors,count(*) FILTER(WHERE status IS NULL)::int AS unknown,max(created_at) AS latest FROM provider_calls WHERE created_at>=now()-interval '1 hour' GROUP BY provider ORDER BY provider LIMIT 100`),
 db.execute(sql`SELECT (SELECT max(ingested_at) FROM raw_events WHERE ingested_at>=now()-interval '24 hours') AS raw,(SELECT max(first_seen_at) FROM tokens WHERE first_seen_at>=now()-interval '24 hours') AS token,(SELECT max(locked_at) FROM conf80_locks WHERE locked_at>=now()-interval '24 hours') AS lock LIMIT 1`)
 ]);
 return {runs:asRows<HealthRow>(runs),queue:asRows<{status:string;type:string;n:number}>(queue),provider:asRows<{provider:string;n:number;errors:number;unknown:number;latest:unknown}>(provider),data:asRows<{raw:unknown;token:unknown;lock:unknown}>(data)[0]};
}
