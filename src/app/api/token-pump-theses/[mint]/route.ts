import { getDb } from "@/lib/db";
import { isSolanaAddress } from "@/lib/logic/address";
import { fetchPumpTheses } from "@/lib/research/pump-theses";
export const preferredRegion="sin1";
export const maxDuration=30;
export const dynamic="force-dynamic";
export async function POST(req:Request,{params}:{params:Promise<{mint:string}>}){
  const {mint}=await params;
  const respond=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
  if(!isSolanaAddress(mint))return respond({error:"Invalid mint."},400);
  // Same-site browser requests only; durable quota is the actual credit protection.
  if(req.headers.get("origin")!==new URL(req.url).origin)return respond({error:"Open the token page to request theses."},403);
  const key=process.env.PUMPFOMO_API_KEY?.trim();
  if(!key)return respond({error:"PumpFOMO is not configured."},503);
  try{
    const result=await fetchPumpTheses(await getDb(),mint,key);
    return respond(result,result.limited?429:200);
  }catch{return respond({error:"Research storage unavailable. Existing evidence is unchanged."},503);}
}
