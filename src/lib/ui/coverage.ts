import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db/index";
import {asDate,asNumber,asRows} from "@/lib/db/rows";
import {quoteState} from "@/lib/ui/reading";

export const COVERAGE_CAP=500;
export type CoverageHours=1|24;
export function coverageHours(x:unknown):CoverageHours{return x==="1"?1:24}
// Display only: stale-while-revalidate may return a prior snapshot after an idle period.
export function coverageFreshness(asOf:unknown,now:number):"fresh"|"overdue"|"unknown"{
 if(typeof asOf!=="number"||!Number.isFinite(asOf)||asOf<=0||!Number.isFinite(now)||asOf>now||!Number.isFinite(new Date(asOf).getTime()))return "unknown";
 return now-asOf>120000?"overdue":"fresh";
}
export type EvidenceRow={
 mint:string;symbol:string|null;status:string;first_seen_at:unknown;price_at:unknown;last_mcap_usd:unknown;last_liq_usd:unknown;
 sniper_hold:boolean;sniper_hold_at:unknown;sniper_promoted_at:unknown;first_t0_at:unknown;t0_passed:boolean;post_release_t0:boolean;
 job_status:string|null;job_run_after:unknown;ready_passing:boolean|null;ready_reason:string|null;ready_eval_at:unknown;ready_locked_at:unknown;locked_at:unknown;
 snapshot_status:string|null;snapshot_due_at:unknown;snapshot_completed_at:unknown;snapshot_missing:unknown;snapshot_errors:unknown;
 source:string|null;source_status:string|null;source_fetched_at:unknown;
};
export type HoldRow={mint:string;symbol:string|null;sniper_hold_at:unknown;sniper_hold_checked_at:unknown;};
const ms=(x:unknown)=>asDate(x)?.getTime()??null;
const validAt=(x:unknown,now:number)=>{const t=ms(x);return t!==null&&t<=now?t:null};
export function evidenceOf(r:EvidenceRow,now:number){
 const seen=validAt(r.first_seen_at,now);
 const t0=validAt(r.first_t0_at,now);
 const attempted=seen!==null&&t0!==null&&t0>=seen;
 const lockAt=validAt(r.locked_at,now);
 const locked=seen!==null&&lockAt!==null&&lockAt>=seen;
 const readyAt=validAt(r.ready_eval_at,now);
 const passing=seen!==null&&r.ready_passing===true&&r.ready_locked_at==null&&r.locked_at==null&&readyAt!==null&&readyAt>=seen;
 const waitingReason=passing?(({mcap_unknown:"Market cap unknown",below_min:"Below recorded minimum",holders_pending:"Holder evidence pending"} as Record<string,string>)[r.ready_reason??""]??"Other recorded waiting condition"):null;
 const held=r.sniper_hold===true;
 const releaseAt=validAt(r.sniper_promoted_at,now);
 const released=!held&&seen!==null&&releaseAt!==null&&releaseAt>=seen;
 const queueOpen=r.job_status==="pending"||r.job_status==="running";
 const quote=quoteState(asNumber(r.last_mcap_usd),ms(r.price_at),now);
 const liq=asNumber(r.last_liq_usd);
 const liquidity=liq===null||liq<0?"Missing / invalid":liq<8500?"Below floor":"At / above floor";
 const sourceAt=validAt(r.source_fetched_at,now);
 // The latest capture source receipt is contextual evidence, not the source of the price field.
 const sourceState=!r.source||!r.source_status||sourceAt===null||seen===null||sourceAt<seen?"Unknown receipt":r.source_status==="error"?"Recorded error":r.source_status==="skipped"?"Skipped receipt":r.source_status==="ok"?"Receipt OK (fields may be missing)":"Unknown receipt";
 const captureDue=validAt(r.snapshot_due_at,now)!==null;
 const captureState=!r.snapshot_status?"No retained snapshot":captureDue&&validAt(r.snapshot_completed_at,now)===null?"Due, no completion recorded":(asNumber(r.snapshot_missing)??0)>0||(asNumber(r.snapshot_errors)??0)>0?"Incomplete recorded snapshot":validAt(r.snapshot_completed_at,now)!==null?"Completion recorded":!captureDue?"Not due / time unverified":"Completion unknown";
 return {attempted,passed:attempted&&r.t0_passed===true,locked,passing,waitingReason,held,released,postReleaseT0:released&&r.post_release_t0===true,queueOpen,awaiting:!attempted&&!held&&queueOpen,queueDue:queueOpen&&validAt(r.job_run_after,now)!==null,
  quote,liquidity,sourceState,captureState};
}
export function summarizeCoverage(rows:EvidenceRow[],holds:HoldRow[],now:number,hours:CoverageHours){
 const truncated=rows.length>COVERAGE_CAP,holdTruncated=holds.length>COVERAGE_CAP;
 const sample=rows.slice(0,COVERAGE_CAP);
 const heldSample=holds.slice(0,COVERAGE_CAP);
 const items=sample.map(r=>({row:r,state:evidenceOf(r,now)}));
 const count=(pred:(item:typeof items[number])=>boolean)=>items.filter(pred).length;
 const oldest=heldSample.map(r=>validAt(r.sniper_hold_at,now)).filter((t):t is number=>t!==null).reduce<number|null>((a,t)=>a===null?t:Math.min(a,t),null);
 const evidence=items.filter(({state:s})=>s.awaiting||!s.attempted||s.passing||s.quote!=="Recent quote"||s.liquidity==="Missing / invalid"||s.sourceState==="Recorded error"||s.captureState==="Due, no completion recorded"||s.captureState==="Incomplete recorded snapshot").slice(0,24);
 return {asOf:now,hours,n:sample.length,truncated,observed:sample.length,attempted:count(i=>i.state.attempted),passed:count(i=>i.state.passed),
  awaiting:count(i=>i.state.awaiting),queueDue:count(i=>i.state.queueDue),notRetained:count(i=>!i.state.attempted&&!i.state.awaiting&&!i.state.held),
  waiting:count(i=>i.state.passing),locked:count(i=>i.state.locked),archived:count(i=>i.row.status==="archived"),rejected:count(i=>i.row.status==="rejected_junk"),
  quoteRecent:count(i=>i.state.quote==="Recent quote"),quoteOlder:count(i=>i.state.quote==="Older quote"),quoteStale:count(i=>i.state.quote==="Stale quote"),quoteUnknown:count(i=>i.state.quote==="Missing quote"||i.state.quote==="Time unverified"),
  liqMissing:count(i=>i.state.liquidity==="Missing / invalid"),liqBelow:count(i=>i.state.liquidity==="Below floor"),
  captureMissing:count(i=>i.state.captureState==="No retained snapshot"),captureDue:count(i=>i.state.captureState==="Due, no completion recorded"),captureIncomplete:count(i=>i.state.captureState==="Incomplete recorded snapshot"),sourceErrors:count(i=>i.state.sourceState==="Recorded error"),sourceUnknown:count(i=>i.state.sourceState==="Unknown receipt"),
  cohortHeld:count(i=>i.state.held),cohortReleased:count(i=>i.state.released),releasedAttempted:count(i=>i.state.postReleaseT0),
  holds:heldSample.length,holdTruncated,oldestHold:oldest,holdDetails:heldSample.slice(0,24),evidence};
}
export type CoverageSnapshot=ReturnType<typeof summarizeCoverage>;
export async function loadCoverage(db:AppDb,hours:CoverageHours,now=Date.now()){
 const at=new Date(now).toISOString(),since=new Date(now-hours*3600000).toISOString();
 // First bound the observed cohort, then fetch scalar receipts using existing mint/time indexes.
 // Never infer missing data from an unavailable query. No provider clients or raw JSON.
 const [rows,holds]=await Promise.all([
 db.execute(sql`
  WITH cohort AS MATERIALIZED (
   SELECT mint,symbol,status,first_seen_at,price_at,last_mcap_usd,last_liq_usd,sniper_hold,sniper_hold_at,sniper_promoted_at
   FROM tokens WHERE first_seen_at>=${since}::timestamptz AND first_seen_at<=${at}::timestamptz
   ORDER BY first_seen_at DESC,mint LIMIT ${COVERAGE_CAP+1}
  )
  SELECT t.*,c.locked_at,r.passing AS ready_passing,r.reason AS ready_reason,r.last_eval_at AS ready_eval_at,r.locked_at AS ready_locked_at,
   (SELECT k.checked_at FROM token_checks k WHERE k.mint=t.mint AND k.stage='t0' AND k.checked_at BETWEEN t.first_seen_at AND ${at}::timestamptz ORDER BY k.checked_at LIMIT 1) AS first_t0_at,
   EXISTS(SELECT 1 FROM token_checks k WHERE k.mint=t.mint AND k.stage='t0' AND k.passed=true AND k.checked_at BETWEEN t.first_seen_at AND ${at}::timestamptz LIMIT 1) AS t0_passed,
   EXISTS(SELECT 1 FROM token_checks k WHERE k.mint=t.mint AND k.stage='t0' AND t.sniper_promoted_at IS NOT NULL AND k.checked_at BETWEEN GREATEST(t.first_seen_at,t.sniper_promoted_at) AND ${at}::timestamptz LIMIT 1) AS post_release_t0,
   j.status AS job_status,j.run_after AS job_run_after,s.status AS snapshot_status,s.due_at AS snapshot_due_at,s.completed_at AS snapshot_completed_at,s.missing AS snapshot_missing,s.errors AS snapshot_errors,
   sc.source,sc.status AS source_status,sc.fetched_at AS source_fetched_at
  FROM cohort t LEFT JOIN conf80_locks c ON c.mint=t.mint
  LEFT JOIN conf80_ready r ON r.mint=t.mint
  LEFT JOIN LATERAL(SELECT status,run_after FROM pipeline_jobs WHERE type='enrich_t0' AND payload ? 'mint' AND payload->>'mint'=t.mint AND status IN ('pending','running') AND created_at<=${at}::timestamptz ORDER BY created_at DESC,id DESC LIMIT 1) j ON true
  LEFT JOIN LATERAL(SELECT id,status,due_at,completed_at,missing,errors FROM capture_snapshots WHERE mint=t.mint AND created_at BETWEEN t.first_seen_at AND ${at}::timestamptz ORDER BY created_at DESC,id DESC LIMIT 1) s ON true
  LEFT JOIN LATERAL(SELECT source,status,fetched_at FROM capture_sources WHERE snapshot_id=s.id AND fetched_at<=${at}::timestamptz ORDER BY fetched_at DESC,source LIMIT 1) sc ON true
  ORDER BY t.first_seen_at DESC,t.mint LIMIT ${COVERAGE_CAP+1}`),
 db.execute(sql`SELECT mint,symbol,sniper_hold_at,sniper_hold_checked_at FROM tokens WHERE sniper_hold=true ORDER BY sniper_hold_checked_at ASC NULLS FIRST,sniper_hold_at ASC NULLS FIRST,mint LIMIT ${COVERAGE_CAP+1}`)
 ]);
 return summarizeCoverage(asRows<EvidenceRow>(rows),asRows<HoldRow>(holds),now,hours);
}
