// Free public endpoint only. No secondary providers or in-window burst retries.
export type Slot = {mint:string; pool:string|null; deadline:string; minutes:number};
type Pair = {chainId?:string;baseToken?:{address?:string};pairAddress?:string;
  priceUsd?:unknown;liquidity?:{usd?:unknown};marketCap?:unknown;fdv?:unknown};
const positive=(x:unknown)=>{
  const n=typeof x==="number" || typeof x==="string" ? Number(x) : NaN;
  return Number.isFinite(n)&&n>0?n:null;
};
const address=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function dexQuote(slot:Slot,pairs:Pair[]){
  const viable=pairs.flatMap(p=>{
    const pool=p?.pairAddress;
    if(p?.chainId!=="solana" || p.baseToken?.address!==slot.mint || !pool ||
       !address.test(pool) || (slot.pool && slot.pool!==pool)) return [];
    const price=positive(p.priceUsd), market=positive(p.marketCap), cap=market??positive(p.fdv);
    if(!price || !cap) return [];
    return [{mint:slot.mint,minutes:slot.minutes,pool,price,cap,
      origin:market?"marketCap":"fdv",liq:positive(p.liquidity?.usd)}];
  });
  return viable.sort((a,b)=>(b.liq??0)-(a.liq??0)||a.pool.localeCompare(b.pool))[0];
}
export type Quote=NonNullable<ReturnType<typeof dexQuote>> & {stamp:string};
export async function liveBatches(slots:Slot[],request:typeof fetch=fetch){
  const quotes:Quote[]=[];
  let cooldown=0,calls=0;
  const unique=[...new Map(slots.filter(s=>address.test(s.mint)).map(s=>[s.mint,s])).values()];
  for(let i=0;i<Math.min(unique.length,60);i+=30){
    const batch=unique.slice(i,i+30).filter(s=>Date.parse(s.deadline)>=Date.now());
    if(!batch.length) continue;
    try{
      calls++;
      const res=await request("https://api.dexscreener.com/tokens/v1/solana/"+batch.map(s=>s.mint).join(","),
        {signal:AbortSignal.timeout(3000),cache:"no-store",redirect:"error"});
      if(res.status===429){
        const raw=res.headers.get("retry-after")??"";
        const seconds=/^\d+$/.test(raw)?Number(raw):(Date.parse(raw)-Date.now())/1000;
        cooldown=Math.max(300,Math.ceil(seconds)||0);
        break;
      }
      if(!res.ok) continue;
      const pairs=await res.json();
      const stamp=new Date().toISOString();
      if(!Array.isArray(pairs)) continue;
      for(const slot of batch){
        const q=dexQuote(slot,pairs);
        if(q && Date.parse(stamp)<=Date.parse(slot.deadline)) quotes.push({...q,stamp});
      }
    }catch{ /* Missed observation. Stored evidence may arrive after close. */ }
  }
  return {quotes,cooldown,calls};
}
