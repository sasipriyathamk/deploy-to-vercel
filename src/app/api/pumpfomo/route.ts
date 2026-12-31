import {getDb} from "@/lib/db";
import {writeDenied} from "@/lib/write-auth";
import {isSolanaAddress} from "@/lib/logic/address";
import { readPumpWithFallback } from "@/lib/social-research/pump";
export const preferredRegion = "sin1";

export async function POST(req:Request){
 const denied=writeDenied(req);
 if(denied)return denied;
 const {mint,kind}=await req.json().catch(()=>null)??{};
 if(typeof mint!=="string"||!isSolanaAddress(mint)||!["theses","candles","callouts"].includes(kind))
 return Response.json({error:"Check the Solana mint and report."},{status:400});
 const key=process.env.PUMPFOMO_API_KEY?.trim();
 if(!key)return Response.json({error:"PumpFomo is unavailable in this environment."},{status:503});
 try{
 const result=await readPumpWithFallback(key,mint,kind,fetch,await getDb());
 return Response.json(result,{headers:{"Cache-Control":"private, no-store"}});
 }catch{return Response.json({error:"Provider unavailable. Check balance before retrying."},{status:502})}
}
