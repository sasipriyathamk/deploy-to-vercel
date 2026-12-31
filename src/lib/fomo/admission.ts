import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
type Db=Pick<AppDb,"execute">;
export type FomoKind="fomo"|"fomo_privy";
export function fomoCap(kind:FomoKind,env=process.env){
 const raw=kind==="fomo"?env.FOMO_DAILY_CALL_CAP:env.FOMO_PRIVY_DAILY_CALL_CAP;
 if(raw===undefined)return kind==="fomo"?40:12;
 const n=/^\d{1,3}$/.test(raw)?Number(raw):NaN;
 return Number.isSafeInteger(n)&&n>=0&&n<=(kind==="fomo"?100:24)?n:0;
}
export async function reserveFomo(db:Db,kind:FomoKind,deadline:number){
 if(process.env.FOMO_PROVIDER_ENABLED!=="1"||!Number.isFinite(deadline)||Date.now()>=deadline||!fomoCap(kind))return false;
 const cap=fomoCap(kind);
 const rows=asRows(await db.execute(sql`WITH slot AS(
 INSERT INTO provider_slots(provider,next_at) VALUES(${kind},clock_timestamp()+interval '250 milliseconds')
 ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '250 milliseconds'
 WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp())
 RETURNING provider)
 INSERT INTO fomo_daily_admissions(kind,day_utc,admitted)
 SELECT ${kind},(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
 ON CONFLICT(kind,day_utc) DO UPDATE SET admitted=fomo_daily_admissions.admitted+1
 WHERE fomo_daily_admissions.admitted<${cap} RETURNING admitted`));
 return rows.length===1&&Date.now()<deadline;
}
export function fomoCooldown(status:number,retryAfter:string|null){
 if(status===429){const raw=retryAfter??"",secs=/^\d+(?:\.\d+)?$/.test(raw)?Number(raw)*1000:Date.parse(raw)-Date.now();return Math.max(60_000,Number.isFinite(secs)?secs:0)}
 if([400,401,403,431].includes(status))return 15*60_000;
 if(status===0||status>=500)return 60_000;
 return 0;
}
export async function receiptFomo(db:Db,kind:FomoKind,status:number,cooldown=0){
 await db.execute(sql`INSERT INTO provider_calls(provider,status) VALUES(${kind},${status})`);
 if(cooldown>0)await db.execute(sql`INSERT INTO provider_slots(provider,next_at,backoff_until)
 VALUES(${kind},clock_timestamp()+(${cooldown}*interval '1 millisecond'),clock_timestamp()+(${cooldown}*interval '1 millisecond'))
 ON CONFLICT(provider) DO UPDATE SET next_at=GREATEST(provider_slots.next_at,EXCLUDED.next_at),
 backoff_until=GREATEST(COALESCE(provider_slots.backoff_until,clock_timestamp()),EXCLUDED.backoff_until)`);
}
