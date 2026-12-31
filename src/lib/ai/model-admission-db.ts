import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {modelDailyCap,modelGate} from "./model-admission.mjs";
type Db=Pick<AppDb,"execute">;
export async function reserveAiModel(db:Db,provider:string,model:string){
 const cap=modelDailyCap(),gate=modelGate(provider,model);
 if(!cap)return false;
 try{
 const rows=asRows(await db.execute(sql`WITH slot AS (
 INSERT INTO provider_slots(provider,next_at) VALUES(${gate},clock_timestamp()+interval '13 seconds')
 ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '13 seconds'
 WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp())
 RETURNING provider)
 INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
 SELECT ${gate},(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
 ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
 WHERE provider_daily_admissions.admitted<${cap} RETURNING admitted`));
 return rows.length===1;
 }catch{return false;}
}
export async function backoffAiModel(db:Db,provider:string,model:string,rateLimited=false){
 const ms=rateLimited?900000:60000;
 await db.execute(sql`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+(${ms}*interval '1 millisecond')) WHERE provider=${modelGate(provider,model)}`).catch(()=>undefined);
}
