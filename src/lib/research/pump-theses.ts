import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows, asDate, asJson } from "@/lib/db/rows";
import { readPump } from "@/lib/social-research/pump";

export const PUMP_DAILY_LIMIT = 300;
export type PumpThesis = { id: string; author: string; text: string; publishedAt: number | null };
export type PumpThesisView = { status: string; attemptedAt: number | null; savedAt: number | null; cost: string | null; items: PumpThesis[] };
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const str = (v: unknown, max=600) => typeof v === "string" ? v.trim().slice(0,max) : "";
function timestamp(value: unknown, now: number) {
  let at = typeof value === "number" ? (value < 1e12 ? value*1000 : value) : typeof value === "string" ? Date.parse(value) : NaN;
  if (typeof value==="string" && /^\d{10,13}$/.test(value)) at=Number(value)*(value.length<=10?1000:1);
  return Number.isFinite(at)&&at>0&&at<=now?at:null;
}
/** Allowlist narrative fields; omit price, positions, market data and provider-generated verdicts. */
export function parsePumpTheses(payload: unknown, now=Date.now()): PumpThesis[] | null {
  let rows: unknown[] | null = Array.isArray(payload) ? payload : null;
  let box=obj(payload);
  for(let depth=0;rows===null&&depth<4;depth++){
    for(const k of ["items","theses","results","records","data","responseObject"]){
      if(Array.isArray(box[k])){rows=box[k] as unknown[];break;}
    }
    if(rows===null)box=obj(box.data??box.responseObject??box.result??box.theses);
  }
  if(rows===null)return null;
  const out:PumpThesis[]=[];const seen=new Set<string>();
  for(const entry of rows.slice(0,200)){
    const r=obj(entry),comment=obj(r.comment),author=obj(r.author??r.user);
    const text=str(r.thesis)||str(r.text)||str(r.content)||str(r.message)||str(r.comment)||str(comment.comment)||str(comment.text);
    if(!text)continue;
    const handle=str(r.userHandle,80)||str(r.username,80)||str(r.author,80)||str(author.username,80)||str(author.handle,80)||str(r.userId,80)||"unknown";
    const publishedAt=timestamp(r.createdAt??r.publishedAt??r.timestamp??r.at??comment.createdAt,now);
    const key=handle.toLowerCase()+"|"+text.toLowerCase();
    if(seen.has(key))continue;seen.add(key);
    out.push({id:str(r.thesisId??r.id??r.calloutId,100)||"row-"+out.length,author:handle,text,publishedAt});
    if(out.length>=60)break;
  }
  return out;
}
export async function loadPumpTheses(db:AppDb,mint:string,cutoff=Date.now()):Promise<PumpThesisView>{
  const [a,b]=await Promise.all([
    db.execute(sql`SELECT status,attempted_at,cost FROM keel_pump_thesis_attempts WHERE mint=${mint} AND attempted_at<=${new Date(cutoff).toISOString()}::timestamptz ORDER BY attempted_at DESC LIMIT 1`),
    db.execute(sql`SELECT completed_at,evidence FROM keel_pump_thesis_attempts WHERE mint=${mint} AND status='ok' AND completed_at<=${new Date(cutoff).toISOString()}::timestamptz ORDER BY completed_at DESC LIMIT 1`)
  ]);
  const latest=asRows<Record<string,unknown>>(a)[0],saved=asRows<Record<string,unknown>>(b)[0];
  return {status:String(latest?.status??"not_requested"),attemptedAt:asDate(latest?.attempted_at)?.getTime()??null,cost:typeof latest?.cost==="string"?latest.cost:null,savedAt:asDate(saved?.completed_at)?.getTime()??null,items:asJson<PumpThesis[]>(saved?.evidence)??[]};
}
/** Reserve one request per tracked mint and 300 attempts globally per IST day, atomically. */
export async function fetchPumpTheses(db:AppDb,mint:string,key:string,read=readPump,triggerAt:string|null=null){
  const [reservation]=asRows<{day:string;slot:number}>(await db.execute(sql`
    INSERT INTO keel_pump_thesis_attempts(day,slot,mint,trigger_kind,trigger_at)
    SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date,s,${mint},${triggerAt?"lock":"manual"},${triggerAt}::timestamptz
    FROM generate_series(1,${PUMP_DAILY_LIMIT}) s
    WHERE EXISTS (SELECT 1 FROM tokens WHERE mint=${mint})
      AND NOT EXISTS (SELECT 1 FROM keel_pump_thesis_attempts WHERE mint=${mint} AND day=(now() AT TIME ZONE 'Asia/Kolkata')::date)
      AND NOT EXISTS (SELECT 1 FROM keel_pump_thesis_attempts WHERE day=(now() AT TIME ZONE 'Asia/Kolkata')::date AND slot=s)
    ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING day::text,slot`));
  if(!reservation)return {limited:true,view:await loadPumpTheses(db,mint)};
  let status="provider_error",cost:string|null=null,items:PumpThesis[]=[]; let providerStatus:number|null=null; let balanceReported=false;
  try{
    const result=read===readPump?await read(key,mint,"theses",fetch,true,db):await read(key,mint,"theses");
    providerStatus=result.providerStatus;
    balanceReported=result.left!==null && result.left.trim()!=="" && Number.isFinite(Number(result.left));
    cost=result.cost?.slice(0,32)??null;
    if(result.providerStatus===404)status="no_coverage";
    else if(result.providerStatus===402)status="credits_unavailable";
    else if(result.providerStatus===401||result.providerStatus===403)status="provider_auth";
    else if(result.providerStatus===429)status="rate_limited";
    else if(!result.error){
      const parsed=parsePumpTheses(result.data);
      if(parsed===null)status="unrecognized_response";
      else if(parsed.length===0)status="empty";
      else {status="ok";items=parsed;}
    }
  }catch{/* retain previous success; no automatic retry */}
  console.info("PumpFOMO thesis attempt",{mint,trigger:triggerAt?"lock":"manual",status,providerStatus,balanceReported,cost});
  await db.execute(sql`UPDATE keel_pump_thesis_attempts SET status=${status},cost=${cost},completed_at=now(),evidence=${JSON.stringify(items)}::jsonb
    WHERE day=${reservation.day}::date AND slot=${reservation.slot} AND mint=${mint} AND status='pending'`);
  return {limited:false,view:await loadPumpTheses(db,mint)};
}


/** Only the immutable lock ledger enrolls automatic supplemental research. */
export async function pumpLockCandidates(db:AppDb,limit=3,onlyFallback=false){
  // Only an explicitly requested fallback can depend on FOMO evidence. On
  // older schemas, referencing the table inside a boolean OR still fails
  // relation resolution. A true fallback with missing evidence must reject.
  const fallbackFilter=onlyFallback?sql`AND EXISTS(SELECT 1 FROM keel_research_watch w
    WHERE w.mint=c.mint AND w.last_attempt_at>=now()-interval '1 hour'
      AND w.last_attempt_at<=now() AND w.status='ok' AND w.thesis_count=0)`:sql``;
  return asRows<{mint:string;locked_at:string}>(await db.execute(sql`
    SELECT c.mint,c.locked_at::text AS locked_at FROM conf80_locks c JOIN tokens t USING(mint)
    WHERE c.locked_at IS NOT NULL AND c.locked_at<=now()
      ${fallbackFilter}
      AND NOT EXISTS (SELECT 1 FROM keel_pump_thesis_attempts a WHERE a.mint=c.mint
        AND (a.day=(now() AT TIME ZONE 'Asia/Kolkata')::date OR (a.status IN ('ok','empty','no_coverage') AND a.attempted_at>=c.locked_at) OR a.status='pending'))
    ORDER BY c.locked_at DESC,c.mint LIMIT ${limit}`));
}
export async function runPumpLockCollection(db:AppDb,read:typeof readPump=readPump,onlyFallback=false){
  const key=process.env.PUMPFOMO_API_KEY?.trim();
  if(!key||process.env.PUMPFOMO_AUTO_DISABLED==="1")return {skipped:"not configured or disabled"};
  // Keep the existing lease/health route so old and new deploys cannot overlap.
  const lease=asRows(await db.execute(sql`INSERT INTO pipeline_runs(route,started_at,finished_at)
    VALUES('pump-milestone',now(),NULL) ON CONFLICT(route) DO UPDATE SET started_at=now(),finished_at=NULL
    WHERE pipeline_runs.started_at<now()-interval '4 minutes' RETURNING route`));
  if(!lease.length)return {skipped:"lease"};
  try{
    // A timed-out request may have been charged: retain the slot, never retry it that day.
    // A request still running normally cannot exceed the 10-minute expiry.
    const expired=asRows(await db.execute(sql`UPDATE keel_pump_thesis_attempts SET status='interrupted',completed_at=now()
      WHERE status='pending' AND attempted_at<now()-interval '10 minutes' RETURNING mint`)).length;
    const [budget]=asRows<{n:number;paused:boolean}>(await db.execute(sql`SELECT count(*) FILTER(WHERE day=(now() AT TIME ZONE 'Asia/Kolkata')::date)::int n,
      coalesce(bool_or((status IN ('provider_error','provider_auth','rate_limited') AND attempted_at>now()-interval '30 minutes')
        OR (status='credits_unavailable' AND trigger_kind<>'milestone' AND attempted_at>now()-interval '6 hours')),false) paused
      FROM keel_pump_thesis_attempts WHERE attempted_at>now()-interval '25 hours'`));
    // Old milestone "credits_unavailable" also meant a missing balance header.
    // A new request still checks an explicitly reported low balance before calling the paid endpoint.
    if(budget?.paused)return {skipped:"provider cooldown",expired};
    const slots=Math.min(3,Math.max(0,PUMP_DAILY_LIMIT-Number(budget?.n??0)));
    if(!slots)return {skipped:"daily quota",expired};
    let attempted=0,saved=0;const statuses:Record<string,number>={};
    for(const c of await pumpLockCandidates(db,slots,onlyFallback)){
      const r=await fetchPumpTheses(db,c.mint,key,read,c.locked_at);
      if(r.limited)continue;
      attempted++;const status=r.view.status;statuses[status]=(statuses[status]??0)+1;
      if(status==="ok")saved++;
      if(["provider_error","provider_auth","rate_limited","credits_unavailable"].includes(status))break;
    }
    return {attempted,saved,statuses,expired,dailyLimit:PUMP_DAILY_LIMIT};
  }finally{await db.execute(sql`UPDATE pipeline_runs SET finished_at=now() WHERE route='pump-milestone'`);}
}
