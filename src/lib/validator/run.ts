import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { isSolanaAddress } from "@/lib/logic/address";
import { catalog, type Probe } from "./catalog";
import { emptyFindings, inspect, hasUnexpected, type Findings } from "./inspect";

type Evidence = { at: string | Date; payload: unknown; state?: string };
type Result = { status:string; http:number|null; sourceAt:string|Date|null; findings:Findings };
const result = (status:string,note?:string,http:number|null=null,sourceAt:string|Date|null=null): Result => ({status,http,sourceAt,findings:emptyFindings(note)});
export function validatorOrigin(env: NodeJS.Dict<string> = process.env): string | null {
  if (env.VERCEL_ENV === "production") return "https://deploy-to-vercel-three.vercel.app";
  // Preview/local must never probe production, including via a forged Host header.
  if (env.VERCEL_ENV === "preview" && /^[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL ?? "")) return "https://"+env.VERCEL_URL;
  return env.NODE_ENV === "production" ? null : "http://localhost:3000";
}
async function json(response: Response): Promise<unknown> {
  const reader=response.body?.getReader(); if(!reader)throw Error("empty");
  const decoder=new TextDecoder(); let bytes=0,raw="";
  try{
    for(;;){const x=await reader.read();if(x.done)break;bytes+=x.value.byteLength;if(bytes>2_000_000)throw Error("oversize");raw+=decoder.decode(x.value,{stream:true});}
    return JSON.parse(raw+decoder.decode());
  }finally{await reader.cancel().catch(()=>{});}
}
function evaluated(payload:unknown,p:Probe,http:number|null,at:Evidence["at"]|null,kind="pass"):Result {
  const findings=inspect(payload,p.rules,p.expectedEmpty);
  const semanticFailure=payload && typeof payload==="object" && ("ok" in payload && payload.ok===false || "error" in payload && typeof payload.error==="string" && payload.error.trim()!=="");
  return {status:semanticFailure?"failed":hasUnexpected(findings)?"partial":kind,http,sourceAt:at,findings};
}
async function cached(db:AppDb,p:Probe,mint:string):Promise<Evidence|undefined>{
  let query;
  if(p.id.startsWith("deepnets/"))query=sql`SELECT COALESCE(fetched_at,requested_at) AS at,payload,state FROM deepnets_api_attempts WHERE mint=${mint} AND endpoint=${p.id.split("/")[1]} ORDER BY requested_at DESC,id DESC LIMIT 1`;
  else if(p.route==="/api/social-research")query=sql`SELECT fetched_at AS at,jsonb_build_object('heat',heat,'subscores',subscores,'counts',counts,'ai',ai,'sources',sources,'timing',timing) AS payload FROM social_reports WHERE mint=${mint} ORDER BY fetched_at DESC LIMIT 1`;
  else if(p.route==="/api/public-mentions")query=sql`SELECT attempted_at AS at,sources AS payload FROM token_public_mentions WHERE mint=${mint}`;
  else if(p.route.startsWith("/api/token-fomo/"))query=sql`SELECT fetched_at AS at,body AS payload FROM fomo_cache WHERE mint='thesis2:'||${mint}`;
  else if(p.route.startsWith("/api/token-ai/"))query=sql`SELECT created_at AS at,jsonb_build_object('text',text,'thesisCount',thesis_count) AS payload FROM token_ai_story WHERE mint=${mint} ORDER BY created_at DESC LIMIT 1`;
  else return;
  return asRows<Evidence>(await db.execute(query))[0];
}
async function probe(db:AppDb,p:Probe,origin:string|null,lock:string|null,alert:string|null,runId:string):Promise<Result>{
  const mint=p.sample==="alert"?alert:lock;
  const route=p.route.replace("[mint]",mint??"11111111111111111111111111111111").replace("[day]",new Date(Date.now()+330*60000).toISOString().slice(0,10));
  if(!origin)return result("skipped","No trusted deployment origin.");
  const isRead=p.mode==="read"||p.mode==="protected";
  if(isRead&&p.sample&&!mint)return result("no_sample","No eligible stored token.");
  const secret=process.env.KEEL_WRITE_PASSCODE?.trim();
  const paid=p.id==="deepnets/token-safety" && process.env.VALIDATOR_DEEPNETS_PAID==="1" && process.env.VERCEL_ENV==="production" && !!secret && !!process.env.DEEPNETS_X402_PRIVATE_KEY?.trim() && !!mint;
  if(p.mode==="premium"&&mint){
    const options=await fetch(origin+route,{method:"OPTIONS",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6500)});
    const advertised=(options.headers.get("allow")??"").split(",").map(x=>x.trim());
    await options.body?.cancel();
    if(!options.ok||!advertised.includes(p.method))return result("failed","Premium route method not advertised.",options.status);
    const saved=await cached(db,p,mint);
    if(paid && (!saved || saved.state!=="ok" || Date.now()-new Date(saved.at).getTime()>86_400_000)){
      // Reserve the daily attempt atomically before any payment. Failed/uncertain attempts consume it.
      const reservation=asRows(await db.execute(sql`UPDATE keel_validator_runs SET paid_day=(now() AT TIME ZONE 'UTC')::date WHERE id=${runId}::uuid AND paid_day IS NULL AND NOT EXISTS (SELECT 1 FROM keel_validator_runs WHERE paid_day=(now() AT TIME ZONE 'UTC')::date) RETURNING id`));
      if(reservation.length){
        const response=await fetch(origin+route,{method:"POST",headers:{"x-keel-passcode":secret!},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(55_000)});
        if(!response.ok){await response.body?.cancel();return result("failed","Paid safety probe failed; no retry.",response.status);}
        return evaluated(await json(response),p,response.status,new Date(),"pass");
      }
    }
    if(saved){
      if(saved.state&&saved.state!=="ok")return result(saved.state==="failed"?"failed":"pending","Saved provider attempt: "+saved.state,options.status,saved.at);
      const checked=evaluated(saved.payload,p,options.status,saved.at,"cached");
      checked.findings.note="Stored provider response; not a fresh provider call.";
      return checked;
    }
    return result("no_sample","Route advertised; no saved response for sampled token.",options.status);
  }
  if(p.mode==="protected"&&!secret)return result("skipped","Server passcode not configured.");
  const response=await fetch(origin+route,{method:isRead?"GET":"OPTIONS",headers:p.mode==="protected"?{"x-keel-passcode":secret!}:{},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6500)});
  if(!response.ok){await response.body?.cancel();return result("failed","HTTP request failed.",response.status);}
  if(isRead){const data=await json(response);return evaluated(data,p,response.status,null);}
  const allowed=(response.headers.get("allow")??"").split(",").map(x=>x.trim());
  await response.body?.cancel();
  if(!allowed.includes(p.method))return result("failed","Expected method not advertised.",response.status);
  if(p.mode==="cron"){
    if(p.id==="cron/validator")return result("contract","Scheduler route exists; actual run is recorded separately.",response.status);
    const row=asRows<{started_at:Date|null;finished_at:Date|null}>(await db.execute(sql`SELECT started_at,finished_at FROM pipeline_runs WHERE route=${p.id.slice(5)}`))[0];
    if(row?.started_at){
      const at=row.finished_at??row.started_at;
      const age=(Date.now()-new Date(at).getTime())/60000;
      return result(p.maxAgeMinutes&&age>p.maxAgeMinutes?"stale":row.finished_at?"observed":"pending",row.finished_at?"Last recorded completion; not proof of success.":"Previously started; no completion recorded.",response.status,at);
    }
    return result("contract","Method advertised; no pipeline execution evidence.",response.status);
  }
  return result(p.mode==="premium"?"no_sample":"contract",p.mode==="premium"?"Method advertised; no saved sample evidence. No provider call made.":"Method advertised; mutation/provider not executed.",response.status);
}
export async function runValidator(db:AppDb) {
  const id=randomUUID(),bucket=new Date(Math.floor(Date.now()/1800000)*1800000).toISOString();
  const inserted=asRows(await db.execute(sql`INSERT INTO keel_validator_runs(id,bucket) VALUES (${id}::uuid,${bucket}::timestamptz) ON CONFLICT (bucket) DO NOTHING RETURNING id`));
  if(!inserted.length)return {skipped:"Already attempted this 30-minute window."};
  try{
    const sample=asRows<{mint:string}>(await db.execute(sql`SELECT mint FROM conf80_locks ORDER BY locked_at DESC LIMIT 1`))[0]?.mint;
    const pro=asRows<{mint:string}>(await db.execute(sql`SELECT mint FROM pro_suggested_alerts ORDER BY entry_at DESC LIMIT 1`))[0]?.mint;
    const lock=sample&&isSolanaAddress(sample)?sample:null,alert=pro&&isSolanaAddress(pro)?pro:null;
    await db.execute(sql`UPDATE keel_validator_runs SET sample_mint=${lock} WHERE id=${id}::uuid`);
    const origin=validatorOrigin();
    for(let i=0;i<catalog.length;i+=4){
      const rows=await Promise.all(catalog.slice(i,i+4).map(async p=>{
        const start=Date.now();
        let r:Result;try{r=await probe(db,p,origin,lock,alert,id);}catch{r=result("failed","Probe failed, timed out, invalid JSON, or evidence unavailable.");}
        return sql`(${id}::uuid,${p.id},${r.sourceAt?new Date(r.sourceAt).toISOString():null}::timestamptz,${r.status},${r.http},${Date.now()-start},${JSON.stringify(r.findings)}::jsonb)`;
      }));
      await db.execute(sql`INSERT INTO keel_validator_checks(run_id,check_id,source_at,status,http_status,duration_ms,findings) VALUES ${sql.join(rows,sql`, `)}`);
    }
    await db.execute(sql`UPDATE keel_validator_runs SET state='complete',finished_at=now() WHERE id=${id}::uuid`);
    await db.execute(sql`DELETE FROM keel_validator_runs WHERE started_at < now()-interval '14 days'`);
    return {id,checks:catalog.length};
  }catch{
    await db.execute(sql`UPDATE keel_validator_runs SET state='failed',finished_at=now() WHERE id=${id}::uuid`).catch(()=>{});
    throw new Error("Validator run could not finish.");
  }
}
