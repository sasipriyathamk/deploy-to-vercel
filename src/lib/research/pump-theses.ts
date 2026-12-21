import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows, asDate, asJson } from "@/lib/db/rows";
import { readPump } from "@/lib/social-research/pump";

export const PUMP_DAILY_LIMIT = 6;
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
/** Reserve one request per tracked mint and six attempts globally per IST day, atomically. */
export async function fetchPumpTheses(db:AppDb,mint:string,key:string,read=readPump){
  const [reservation]=asRows<{day:string;slot:number}>(await db.execute(sql`
    INSERT INTO keel_pump_thesis_attempts(day,slot,mint)
    SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date,s,${mint}
    FROM generate_series(1,${PUMP_DAILY_LIMIT}) s
    WHERE EXISTS (SELECT 1 FROM tokens WHERE mint=${mint})
      AND NOT EXISTS (SELECT 1 FROM keel_pump_thesis_attempts WHERE mint=${mint} AND day=(now() AT TIME ZONE 'Asia/Kolkata')::date)
      AND NOT EXISTS (SELECT 1 FROM keel_pump_thesis_attempts WHERE day=(now() AT TIME ZONE 'Asia/Kolkata')::date AND slot=s)
    ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING day::text,slot`));
  if(!reservation)return {limited:true,view:await loadPumpTheses(db,mint)};
  let status="provider_error",cost:string|null=null,items:PumpThesis[]=[];
  try{
    const result=await read(key,mint,"theses");
    cost=result.cost?.slice(0,32)??null;
    if(result.providerStatus===404)status="no_coverage";
    else if(result.providerStatus===402)status="credits_unavailable";
    else if(!result.error){
      const parsed=parsePumpTheses(result.data);
      if(parsed===null)status="unrecognized_response";
      else if(parsed.length===0)status="empty";
      else {status="ok";items=parsed;}
    }
  }catch{/* retain previous success; no automatic retry */}
  await db.execute(sql`UPDATE keel_pump_thesis_attempts SET status=${status},cost=${cost},completed_at=now(),evidence=${JSON.stringify(items)}::jsonb
    WHERE day=${reservation.day}::date AND slot=${reservation.slot} AND mint=${mint}`);
  return {limited:false,view:await loadPumpTheses(db,mint)};
}
