// Provider/model budget shared by TS and JS callers using the same durable
// provider_daily_admissions (Phase 1e) and provider_slots.
export function modelDailyCap(env=process.env){
 const raw=env.KEEL_AI_MODEL_DAILY_CAP??"20";
 return /^\d{1,3}$/.test(raw)&&Number(raw)<=100?Number(raw):0;
}
export function modelGate(provider,model){
 return "ai:"+(provider==="gateway"?"vercel-ai-gateway":provider)+":"+model;
}
export const claimModelSql=`WITH slot AS (
 INSERT INTO provider_slots(provider,next_at) VALUES($1,clock_timestamp()+interval '13 seconds')
 ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '13 seconds'
 WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp())
 RETURNING provider)
 INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
 SELECT $1,(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
 ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
 WHERE provider_daily_admissions.admitted<$2 RETURNING admitted`;
export const modelBackoffSql=`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+($2*interval '1 millisecond')) WHERE provider=$1`;
export async function claimModel(query,provider,model){
 const cap=modelDailyCap();
 if(!query||!cap)return false;
 try{return (await query(claimModelSql,[modelGate(provider,model),cap]))?.length===1}catch{return false}
}
export async function modelBackoff(query,provider,model,status){
 if(!query)return;
 const delay=status===429?15*60_000:60_000;
 try{await query(modelBackoffSql,[modelGate(provider,model),delay]);}catch{}
}
