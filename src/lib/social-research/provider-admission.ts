import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
type Db=Pick<AppDb,"execute">;
function cap(raw:string|undefined, fallback:number,max:number){
 if(raw==null)return fallback;
 return /^\d{1,4}$/.test(raw)&&Number(raw)<=max?Number(raw):0;
}
export function socialProviderGate(input:RequestInfo|URL,init?:RequestInit):{name:string;limit:number}|null{
 const url=new URL(input instanceof Request?input.url:String(input));
 if(url.hostname==="api.monid.ai"){
   let paid=false;
   if(url.pathname==="/v1/run"){
     // Require explicit zero-cost free endpoint for an uncharged run.
     const body=JSON.parse(String(init?.body??"{}"));
     paid=!(typeof body.endpoint==="string"&&body.endpoint.startsWith("/free/")&&body.maxCost===0);
   }
   return paid?{name:"monid-paid",limit:process.env.MONID_ALLOW_PAID_FALLBACK==="1"?cap(process.env.KEEL_MONID_PAID_DAILY_CAP,0,30):0}
     :{name:"monid-free",limit:cap(process.env.KEEL_MONID_FREE_DAILY_CAP,150,500)};
 }
 if(url.hostname==="api.exa.ai"||url.hostname==="api.tavily.com")return {name:url.hostname==="api.exa.ai"?"exa":"tavily",limit:cap(process.env.KEEL_WEB_RESEARCH_DAILY_CAP,0,30)};
 return null;
}
export async function admitSocialProvider(db:Db,gate:{name:string;limit:number}){
 if(!gate.limit)return false;
 try{
  // Serialize reservations by provider; preserve shared circuit backoff.
  const rows=asRows(await db.execute(sql`WITH slot AS (
    INSERT INTO provider_slots(provider,next_at) VALUES(${gate.name},clock_timestamp())
    ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()
    WHERE provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp()
    RETURNING provider
  ) INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
    SELECT ${gate.name},(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
    ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
    WHERE provider_daily_admissions.admitted<${gate.limit} RETURNING admitted`));
  return rows.length===1;
 }catch{return false;}
}
async function cooldown(db:Db,name:string,rateLimited:boolean){
 await db.execute(sql`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+(${rateLimited?900000:60000}*interval '1 millisecond')) WHERE provider=${name}`).catch(()=>{});
}
export function guardedSocialFetch(db:Db,transport:typeof fetch=fetch):typeof fetch{
 return async(input,init)=>{
  const gate=socialProviderGate(input,init);
  if(gate&&!await admitSocialProvider(db,gate))throw Error("Provider cap or cooldown");
  try{
   const res=await transport(input,init);
   if(gate)await db.execute(sql`INSERT INTO provider_calls(provider,status) VALUES(${gate.name},${res.status})`).catch(()=>{});
   if(gate&&(res.status===429||res.status===401||res.status===403||res.status>=500))await cooldown(db,gate.name,res.status===429);
   return res;
  }catch(error){if(gate)await cooldown(db,gate.name,false);throw error;}
 };
}
