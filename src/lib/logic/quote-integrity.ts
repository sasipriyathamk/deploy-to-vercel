import {sql} from "drizzle-orm";
import {isPumpfunCurveDex} from "@/lib/curve-pair";
import type {AppDb} from "@/lib/db";
import {asRows,asNumber} from "@/lib/db/rows";
import {marketReceiptPatch,trueMarketCap} from "@/lib/logic/market-receipt.mjs";
import type {MarketSnapshot} from "@/lib/logic/funnel";
type Quote={priceUsd?:number|null;mcapUsd?:number|null;observedAt?:string|null;source?:string;dexId?:string|null;poolAddress?:string|null};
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
 if(!Number.isFinite(at)||at>now||now-at>5*60000||family(q.source??"")===family(other.source??""))return false;
 // A pool-to-pool comparison must refer to the same pool. Token-scoped references
 // can corroborate price/MC, never liquidity or another physical pool's fields.
 if(q.poolAddress&&other.poolAddress&&q.poolAddress!==other.poolAddress)return false;
 const pairs=[[positive(q.priceUsd),positive(other.priceUsd)],[positive(q.mcapUsd),positive(other.mcapUsd)]].filter(([a])=>a!=null);
 // A reference that lacks any observed candidate core field is incomplete evidence.
 return pairs.length>0&&pairs.every(([a,b])=>b!=null&&move(a,b)<=1.3);
}
const positiveNumber=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>0?v:null;
function observedBeforeFetch(observed:number,fetched:unknown,now:number):boolean{
 const f=time(fetched);
 return Number.isFinite(observed)&&observed>0&&observed<=now&&now-observed<=5*60000&&f!=null&&Number.isFinite(f)&&observed<=f&&f<=now;
}
function dexReference(payload:unknown,fetched:unknown,mint:string,now:number):Quote|null{
 if(!payload||typeof payload!=="object")return null;
 const d=payload as MarketSnapshot,r=marketReceiptPatch(d,mint,now).marketReceipt;
 if(!r||r.source!==d.source||r.mint!==d.baseMint||r.pool!==(d.poolAddress??null)||Date.parse(d.observedAt??"")!==r.observedAt||
   !observedBeforeFetch(r.receivedAt,fetched,now))return null;
 return {source:r.source,priceUsd:r.fields.price,mcapUsd:trueMarketCap(r),observedAt:new Date(r.observedAt).toISOString(),dexId:d.dexId,poolAddress:r.pool};
}
function jupiterReference(payload:unknown,fetched:unknown,mint:string,now:number):Quote|null{
 if(!payload||typeof payload!=="object")return null;
 const j=payload as Record<string,unknown>,at=typeof j.at==="string"?Date.parse(j.at):NaN;
 if(j.mint!==mint||j.none||!observedBeforeFetch(at,fetched,now))return null;
 return {source:"jupiter",priceUsd:positiveNumber(j.price),mcapUsd:j.capOrigin==="jupiter.marketCap"?positiveNumber(j.mcap):null,observedAt:new Date(at).toISOString()};
}
function gmgnReference(payload:unknown,fetched:unknown,mint:string,now:number):Quote|null{
 if(!payload||typeof payload!=="object")return null;
 const g=payload as Record<string,unknown>;
 // Only fresh exact mint responses explicitly marked by the GMGN source writer.
 // Legacy row key/persist time is not chain observation identity or complete proof.
 const at=typeof g.quoteReceivedAt==="number"?g.quoteReceivedAt:NaN;
 if(g.quoteMint!==mint||!["rank","info","watch"].includes(String(g.src))||!observedBeforeFetch(at,fetched,now)||
   typeof g.at!=="number"||!Number.isFinite(g.at)||g.at<at||g.at>now)return null;
 return {source:"gmgn",priceUsd:positiveNumber(g.priceUsd),mcapUsd:g.src==="rank"?positiveNumber(g.mcapUsd):null,observedAt:new Date(at).toISOString()};
}
/** Existing cache and GMGN only: no extra provider requests for normal readings. Rejected quotes never reach price or peak writes. */
export async function guardQuotes<T extends Quote>(db:AppDb,quotes:Map<string,T>,defaultSource:string):Promise<Map<string,T>>{
 if(!quotes.size)return quotes;
 // Reject invalid/missing/future observation times before they can reach a cache or writer.
 // No invented timestamps or quarantine records with fictitious event clocks.
 const clockNow=Date.now();
 for(const [mint,q] of quotes){const at=q.observedAt?Date.parse(q.observedAt):NaN;if(!Number.isFinite(at)||at<=0||at>clockNow)quotes.delete(mint);}
 if(!quotes.size)return quotes;
 const ids=JSON.stringify([...quotes.keys()]);
 const rows=asRows<Record<string,unknown>>(await db.execute(sql`
 SELECT t.mint,t.last_price_usd,t.last_mcap_usd,t.price_at,t.gmgn,t.gmgn_at,t.dex_id,t.graduated,
 j.payload jup,j.fetched_at jup_fetched_at,d.payload dex,d.fetched_at dex_fetched_at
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
  const now=Date.now(),d=dexReference(r.dex,r.dex_fetched_at,mint,now);
  if(graduated&&isPumpfunCurveDex(q.dexId)){
   rejected.push({mint,observed_at:q.observedAt??new Date().toISOString(),source:q.source,reason:"dead_curve_pair",price_usd:q.priceUsd??null,mcap_usd:q.mcapUsd??null,baseline_price:positive(r.last_price_usd),baseline_mcap:positive(r.last_mcap_usd),payload:{quote:q,references:[]}});
   quotes.delete(mint);continue;
  }
  let baseline={price:positive(r.last_price_usd),mc:positive(r.last_mcap_usd),at:time(r.price_at)};
  const storedMc=baseline.mc, cachedMc=positive(d?.mcapUsd);
  const baselineIsCurve=graduated&&(isPumpfunCurveDex(typeof r.dex_id==="string"?r.dex_id:null)||(!!d&&isPumpfunCurveDex(d.dexId)&&storedMc!=null&&cachedMc!=null&&Math.abs(cachedMc/storedMc-1)<=0.01));
  if(baselineIsCurve)baseline={price:null,mc:null,at:null};
  const reason=suspiciousQuote(q,baseline);if(!reason)continue;
  const refs=[gmgnReference(r.gmgn,r.gmgn_at,mint,now),jupiterReference(r.jup,r.jup_fetched_at,mint,now),d].filter((a):a is Quote=>a!==null);
  if(reason==="extreme_unconfirmed_move"&&refs.some(ref=>agrees(q,ref,now)))continue;
  rejected.push({mint,observed_at:q.observedAt??new Date(now).toISOString(),source:q.source,reason,price_usd:q.priceUsd??null,mcap_usd:q.mcapUsd??null,baseline_price:baseline.price,baseline_mcap:baseline.mc,payload:{quote:q,references:refs}});
  quotes.delete(mint);
 }
 if(rejected.length)await db.execute(sql`INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,price_usd,mcap_usd,baseline_price,baseline_mcap,payload)
 SELECT mint,observed_at,source,reason,price_usd,mcap_usd,baseline_price,baseline_mcap,payload FROM jsonb_to_recordset(${JSON.stringify(rejected)}::jsonb) AS r(mint text,observed_at timestamptz,source text,reason text,price_usd float8,mcap_usd float8,baseline_price float8,baseline_mcap float8,payload jsonb) ON CONFLICT DO NOTHING`);
 return quotes;
}
