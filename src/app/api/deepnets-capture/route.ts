import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { isSolanaAddress } from "@/lib/logic/address";
import { writeDenied } from "@/lib/write-auth";
import { readCapture, claimCapture, finishCapture, saveCapture } from "@/lib/ui/deepnets-jobs";
import { runRequestedCapture } from "@/lib/ui/deepnets-server";
import { invalidateDegen } from "@/lib/degen/read";
import { invalidate } from "@/lib/desk/read";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const preferredRegion="sin1";
export const maxDuration=120;
const out=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const validLease=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export async function GET(req:Request) {
  const denied=writeDenied(req);if(denied)return denied;
  const mint=new URL(req.url).searchParams.get("mint")??"";
  if(!isSolanaAddress(mint))return out({error:"Invalid mint"},400);
  return out({job:await readCapture(await getDb(),mint)});
}
export async function POST(req:Request) {
  const denied=writeDenied(req);if(denied)return denied;
  const raw=await req.text();if(raw.length>40000)return out({error:"Capture too large"},413);
  let b:Record<string,unknown>;try{b=JSON.parse(raw);if(!b||typeof b!=="object"||Array.isArray(b))throw Error();}catch{return out({error:"Invalid JSON"},400)}
  const db=await getDb();
  if(b.action==="claim")return out({job:await claimCapture(db)});
  const mint=typeof b.mint==="string"?b.mint:"";
  if(!isSolanaAddress(mint))return out({error:"Invalid mint"},400);
  if(b.action==="request"){const job=await runRequestedCapture(db,mint);return job&&job.state!=="queued"?out({job}):out({error:"Token is not an eligible unreviewed active lock, or its quote needs refreshing"},409);}
  if(b.action==="finish"){
    if(!validLease(b.lease))return out({error:"Invalid lease"},400);
    const e=b.evidence;
    const reason=typeof b.reason==="string"?b.reason.slice(0,200):undefined;
    let evidence:null|{url:string;text:string;visibleMintConfirmed:boolean}=null;
    if(e&&typeof e==="object"){
      const r=e as Record<string,unknown>;
      if(typeof r.url!=="string"||typeof r.text!=="string"||r.text.length>30000||r.visibleMintConfirmed!==true)return out({error:"Invalid evidence"},400);
      evidence={url:r.url,text:r.text,visibleMintConfirmed:true};
    }
    const job=await finishCapture(db,mint,b.lease,evidence,reason);return job?out({job}):out({error:"Lease expired or invalid"},409);
  }
  if(b.action==="save"){
    const result=await saveCapture(db,mint,b.acceptAge===true);if(result.ok){invalidate();invalidateDegen();}
    return out(result,result.ok?200:409);
  }
  return out({error:"Unknown action"},400);
}
