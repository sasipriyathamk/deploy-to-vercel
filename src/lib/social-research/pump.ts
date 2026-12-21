/** Credit-bounded manual PumpFOMO fetch; explicit upstream status and fallback provenance. */
export type PumpKind = "theses" | "candles" | "callouts";
export type PumpResult = { cost: string | null; left: string | null; data: unknown; error: string | null; providerStatus: number; requestedKind: PumpKind; actualKind: PumpKind; fallbackReason?: string };
export async function readPump(key: string, mint: string, kind: PumpKind, fetchImpl: typeof fetch = fetch, requireKnownBalance=false): Promise<PumpResult> {
 const read=(route:string)=>fetchImpl("https://api.pumpfomo.com/v1/"+route,{headers:{Authorization:"Bearer "+key},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(9000)});
 const ping=await read("ping");
 const left=ping.headers.get("x-credits-remaining");
 const empty={cost:null,left,data:null,requestedKind:kind,actualKind:kind};
 if(!ping.ok)return {...empty,error:"PumpFomo authentication check returned "+ping.status,providerStatus:ping.status};
 if(requireKnownBalance && (left===null || left.trim()==="" || !Number.isFinite(Number(left))))return {...empty,error:"PumpFomo balance not reported; automatic fetch paused.",providerStatus:402};
 if(left!==null && left.trim()!=="" && Number.isFinite(Number(left)) && Number(left)<4)return {...empty,error:"Insufficient reported PumpFomo credits.",providerStatus:402};
 const path=kind==="callouts"?"pump/coins/"+mint+"/callouts?limit=100":"fomo/tokens/solana/"+mint+(kind==="theses"?"/theses?minUsd=0":"/candles?interval=1h&count=96");
 const res=await read(path);
 return {cost:res.headers.get("x-credits-cost"),left:res.headers.get("x-credits-remaining"),data:res.ok?await res.json():null,error:res.ok?null:res.status===404?"No coverage for this mint.":"Provider returned "+res.status,providerStatus:res.status,requestedKind:kind,actualKind:kind};
}
export async function readPumpWithFallback(key:string,mint:string,kind:PumpKind,fetchImpl:typeof fetch=fetch):Promise<PumpResult>{
 const initial=await readPump(key,mint,kind,fetchImpl);
 // Retry via callouts only after an explicit zero-credit upstream 503. Never retry if cost is unknown.
 if(kind==="theses" && initial.providerStatus===503 && initial.cost!==null && initial.cost.trim()!=="" && Number(initial.cost)===0){
   const backup=await readPump(key,mint,"callouts",fetchImpl);
   return {...backup,requestedKind:kind,fallbackReason:"Thesis provider returned 503; showing callouts instead."};
 }
 return initial;
}

