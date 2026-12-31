import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
type Db=Pick<AppDb,"execute">;
/** Credit-bounded manual PumpFOMO fetch; explicit upstream status and fallback provenance. */
export type PumpKind = "theses" | "candles" | "callouts";
export type PumpResult = { cost: string | null; left: string | null; data: unknown; error: string | null; providerStatus: number; requestedKind: PumpKind; actualKind: PumpKind; fallbackReason?: string };
export async function readPump(key: string, mint: string, kind: PumpKind, fetchImpl: typeof fetch = fetch, requireKnownBalance=false,db?:Db): Promise<PumpResult> {
 const capRaw=process.env.PUMPFOMO_DAILY_CALL_CAP??"0",cap=/^\d{1,2}$/.test(capRaw)?Number(capRaw):0;
 const denied={cost:null,left:null,data:null,requestedKind:kind,actualKind:kind,error:"Paid provider disabled or budget unavailable.",providerStatus:429};
 if(fetchImpl===fetch&&(!db||process.env.PUMPFOMO_PAID_ENABLED!=="1"||cap<=0||cap>20))return denied;
 const read=async(route:string)=>{
 if(db){
   if(process.env.PUMPFOMO_PAID_ENABLED!=="1"||cap<=0||cap>20)throw Error("Paid fallback disabled");
   const rows=asRows(await db.execute(sql`WITH slot AS(INSERT INTO provider_slots(provider,next_at) VALUES('pumpfomo',clock_timestamp()+interval '250 milliseconds')
    ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '250 milliseconds'
    WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp()) RETURNING provider)
    INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
    SELECT 'pumpfomo',(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
    ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
    WHERE provider_daily_admissions.admitted<${cap} RETURNING admitted`));
   if(rows.length!==1)throw Error("Paid fallback cap/circuit");
 }
 const response=await fetchImpl("https://api.pumpfomo.com/v1/"+route,{headers:{Authorization:"Bearer "+key},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(9000)});
 if(db){
   await db.execute(sql`INSERT INTO provider_calls(provider,status) VALUES('pumpfomo',${response.status})`);
   if([400,401,402,403,429].includes(response.status)||response.status>=500)
    await db.execute(sql`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+interval '30 minutes') WHERE provider='pumpfomo'`);
 }
 return response;
 };
 const ping=await read("ping");
 const left=ping.headers.get("x-credits-remaining");
 const empty={cost:null,left,data:null,requestedKind:kind,actualKind:kind};
 if(!ping.ok)return {...empty,error:"PumpFomo authentication check returned "+ping.status,providerStatus:ping.status};
 if((requireKnownBalance||db) && (left===null || left.trim()==="" || !Number.isFinite(Number(left))))return {...empty,error:"PumpFomo balance not reported; automatic fetch paused.",providerStatus:402};
 if(left!==null && left.trim()!=="" && Number.isFinite(Number(left)) && Number(left)<4)return {...empty,error:"Insufficient reported PumpFomo credits.",providerStatus:402};
 const path=kind==="callouts"?"pump/coins/"+mint+"/callouts?limit=100":"fomo/tokens/solana/"+mint+(kind==="theses"?"/theses?minUsd=0":"/candles?interval=1h&count=96");
 if(db)await new Promise(resolve=>setTimeout(resolve,250));
 const res=await read(path);
 return {cost:res.headers.get("x-credits-cost"),left:res.headers.get("x-credits-remaining"),data:res.ok?await res.json():null,error:res.ok?null:res.status===404?"No coverage for this mint.":"Provider returned "+res.status,providerStatus:res.status,requestedKind:kind,actualKind:kind};
}
export async function readPumpWithFallback(key:string,mint:string,kind:PumpKind,fetchImpl:typeof fetch=fetch,db?:Db):Promise<PumpResult>{
 const initial=await readPump(key,mint,kind,fetchImpl,false,db);
 // Retry via callouts only after an explicit zero-credit upstream 503. Never retry if cost is unknown.
 if(kind==="theses" && initial.providerStatus===503 && initial.cost!==null && initial.cost.trim()!=="" && Number(initial.cost)===0){
   const backup=await readPump(key,mint,"callouts",fetchImpl,false,db);
   return {...backup,requestedKind:kind,fallbackReason:"Thesis provider returned 503; showing callouts instead."};
 }
 return initial;
}

