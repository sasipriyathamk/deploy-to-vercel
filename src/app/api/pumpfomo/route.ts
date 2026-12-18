import {writeDenied} from "@/lib/write-auth";
import {isSolanaAddress} from "@/lib/logic/address";
export const preferredRegion = "sin1";

export async function POST(req:Request){
 const denied=writeDenied(req);
 if(denied)return denied;
 const {mint,kind}=await req.json().catch(()=>null)??{};
 if(typeof mint!=="string"||!isSolanaAddress(mint)||!["theses","candles","callouts"].includes(kind))
 return Response.json({error:"Check the Solana mint and report."},{status:400});
 const key=process.env.PUMPFOMO_API_KEY?.trim();
 if(!key)return Response.json({error:"PumpFomo is unavailable in this environment."},{status:503});
 const path=kind==="callouts"?"pump/coins/"+mint+"/callouts?limit=100":
 "fomo/tokens/solana/"+mint+(kind==="theses"?"/theses?minUsd=0":"/candles?interval=1h&count=96");
 const read=(route:string)=>fetch("https://api.pumpfomo.com/v1/"+route,{
 headers:{Authorization:"Bearer "+key},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(9000)});
 try{
 const ping=await read("ping");
 if(!ping.ok) return Response.json({error:"PumpFomo authentication check returned "+ping.status},{status:502});
 const balance=ping.headers.get("x-credits-remaining");
 if(balance!==null && balance.trim()!=="" && Number.isFinite(Number(balance)) && Number(balance)<4)
 return Response.json({error:"Insufficient reported PumpFomo credits."},{status:402});
 const res=await read(path);
 const cost=res.headers.get("x-credits-cost"),left=res.headers.get("x-credits-remaining");
 const data=res.ok?await res.json():null;
 return Response.json({cost,left,data,error:res.ok?null:res.status===404?"No coverage for this mint.":"Provider returned "+res.status},{headers:{"Cache-Control":"private, no-store"}});
 }catch{return Response.json({error:"Provider unavailable. Check balance before retrying."},{status:502})}
}
