import {sql} from "drizzle-orm";
import {isPumpfunCurveDex} from "@/lib/curve-pair";
import type {AppDb} from "@/lib/db";
import {asRows,asNumber} from "@/lib/db/rows";
type Quote={priceUsd?:number|null;mcapUsd?:number|null;observedAt?:string|null;source?:string;dexId?:string|null};
type Base={price:number|null;mc:number|null;at:number|null};
const positive=(v:unknown)=>{const n=asNumber(v);return n!=null&&n>0&&Number.isFinite(n)?n:null;};
const time=(v:unknown)=>v==null?null:new Date(v as string).getTime();
const move=(a:unknown,b:unknown)=>{const x=positive(a),y=positive(b);return x&&y?Math.max(x/y,y/x):1;};
export function suspiciousQuote(q:Quote,b:Base,now=Date.now()):string|null{
 const at=q.observedAt?Date.parse(q.observedAt):now;
 const age=b.at==null?Infinity:Math.max(0,at-b.at);
 if(positive(q.priceUsd)&&positive(q.mcapUsd)&&positive(b.price)&&positive(b.mc)&&move(q.mcapUsd!/q.priceUsd!,b.mc!/b.price!)>5)return "price_market_cap_mismatch";
 const change=Math.max(move(q.priceUsd,b.price),move(q.mcapUsd,b.mc));
 return change>=100||(age<=30*60000&&change>=10)?"extreme_unconfirmed_move":null;
}
function family(s:string){return s.startsWith("dex")?"dex":s.startsWith("jup")?"jupiter":s.startsWith("gmgn")?"gmgn":s;}
function agrees(q:Quote,other:Quote,now:number){
 const at=other.observedAt?Date.parse(other.observedAt):NaN;
 if(!Number.isFinite(at)||Math.abs(now-at)>5*60000||family(q.source??"")===family(other.source??""))return false;
 const pairs=[[positive(q.priceUsd),positive(other.priceUsd)],[positive(q.mcapUsd),positive(other.mcapUsd)]].filter(([a,b])=>a!=null&&b!=null);
 return pairs.length>0&&pairs.every(([a,b])=>move(a,b)<=1.3);
}
/** Existing cache and GMGN only: no extra provider requests for normal readings. Rejected quotes never reach price or peak writes. */
export async function guardQuotes<T extends Quote>(db:AppDb,quotes:Map<string,T>,defaultSource:string):Promise<Map<string,T>>{
 if(!quotes.size)return quotes;
 const ids=JSON.stringify([...quotes.keys()]);
 const rows=asRows<Record<string,unknown>>(await db.execute(sql`
 SELECT t.mint,t.last_price_usd,t.last_mcap_usd,t.price_at,t.gmgn,t.dex_id,t.graduated,
 j.payload jup,d.payload dex
 FROM tokens t LEFT JOIN market_cache j ON j.cache_key='jupq:'||t.mint
 LEFT JOIN market_cache d ON d.cache_key='dex:'||t.mint
 WHERE t.mint IN (SELECT jsonb_array_elements_text(${ids}::jsonb))`));
 const rejected:Record<string,unknown>[]=[];
 for(const r of rows){
  const mint=String(r.mint),raw=quotes.get(mint);if(!raw)continue;
  const q={...raw,source:raw.source??defaultSource};
  // CRY-224: a dead pumpfun curve reading on a graduated token is never accepted, and a stored curve reading
  // (tokens.dex_id pumpfun, or the cached Dex snapshot is the curve pair at the stored MC) is never the baseline.
  const graduated=r.graduated===true;
  const d=r.dex as (Quote&{dexId?:string|null})|null;
  if(graduated&&isPumpfunCurveDex(q.dexId)){
   rejected.push({mint,observed_at:q.observedAt??new Date().toISOString(),source:q.source,reason:"dead_curve_pair",price_usd:q.priceUsd??null,mcap_usd:q.mcapUsd??null,baseline_price:positive(r.last_price_usd),baseline_mcap:positive(r.last_mcap_usd),payload:{quote:q,references:[]}});
   quotes.delete(mint);continue;
  }
  let baseline={price:positive(r.last_price_usd),mc:positive(r.last_mcap_usd),at:time(r.price_at)};
  const storedMc=baseline.mc, cachedMc=positive(d?.mcapUsd);
  const baselineIsCurve=graduated&&(isPumpfunCurveDex(typeof r.dex_id==="string"?r.dex_id:null)||(!!d&&isPumpfunCurveDex(d.dexId)&&storedMc!=null&&cachedMc!=null&&Math.abs(cachedMc/storedMc-1)<=0.01));
  if(baselineIsCurve)baseline={price:null,mc:null,at:null};
  const reason=suspiciousQuote(q,baseline);if(!reason)continue;
  const g=r.gmgn as Record<string,unknown>|null,j=r.jup as Record<string,unknown>|null;
  const now=Date.now();
  const refs:Quote[]=[{source:"gmgn",priceUsd:positive(g?.priceUsd),mcapUsd:positive(g?.mcapUsd),observedAt:positive(g?.at)?new Date(Number(g!.at)).toISOString():null},{source:"jupiter",priceUsd:positive(j?.price),mcapUsd:positive(j?.mcap),observedAt:typeof j?.at==="string"?j.at:null},...(d?[d]:[])];
  if(reason==="extreme_unconfirmed_move"&&refs.some(ref=>agrees(q,ref,now)))continue;
  rejected.push({mint,observed_at:q.observedAt??new Date(now).toISOString(),source:q.source,reason,price_usd:q.priceUsd??null,mcap_usd:q.mcapUsd??null,baseline_price:baseline.price,baseline_mcap:baseline.mc,payload:{quote:q,references:refs}});
  quotes.delete(mint);
 }
 if(rejected.length)await db.execute(sql`INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,price_usd,mcap_usd,baseline_price,baseline_mcap,payload)
 SELECT mint,observed_at,source,reason,price_usd,mcap_usd,baseline_price,baseline_mcap,payload FROM jsonb_to_recordset(${JSON.stringify(rejected)}::jsonb) AS r(mint text,observed_at timestamptz,source text,reason text,price_usd float8,mcap_usd float8,baseline_price float8,baseline_mcap float8,payload jsonb) ON CONFLICT DO NOTHING`);
 return quotes;
}
