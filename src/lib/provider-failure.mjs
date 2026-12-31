import {base58} from "@scure/base";
export function validBirdeyeMint(mint){try{return typeof mint==="string"&&base58.decode(mint).length===32;}catch{return false;}}
/** Key-present does not authorize a paid fallback. Default OFF; cap hard max 50/day.
 * @param {Record<string,string|undefined>} env
 */
export function keyedFallbackCap(env=process.env){
 const raw=env.KEEL_KEYED_FALLBACK_DAILY_CAP;
 return typeof raw==="string" && /^\d{1,2}$/.test(raw) && Number(raw)<=50 ? Number(raw):0;
}
export function providerCooldown(status,retryAfter,now=Date.now()){
 if(status===429){
  const numeric=typeof retryAfter==="string"&&/^\d+(?:\.\d+)?$/.test(retryAfter.trim())?Number(retryAfter)*1000:NaN;
  const date=typeof retryAfter==="string"?Date.parse(retryAfter)-now:NaN;
  const delay=Number.isFinite(numeric)?numeric:Number.isFinite(date)?date:0;
  return Math.max(60_000,Math.min(86_400_000,delay||0));
 }
 // Bad request/auth: suppress repeated malformed or unsupported calls.
 if([400,401,403].includes(status))return 15*60_000;
 if(status===0||status>=500)return 60_000;
 return 0;
}
