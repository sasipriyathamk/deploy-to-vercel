import { after } from "next/server";
import {refreshEntryQuoteLane} from "@/lib/omega/refresh";
import { scanEntries } from "@/lib/signals/store";
import { cronAuthorized, unauthorized, withDb, HttpError } from "@/lib/http";
import { runPostPoll } from "@/lib/post-poll";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 120;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  const started=Date.now();
  return withDb(async db=>{
    const result=await runPostPoll(db);
    if (!("skipped" in result)) after(async()=>{
      try {if(Date.now()+10000<started+100000)console.info("[keel] entry_quote_lane",JSON.stringify(await refreshEntryQuoteLane(db,Math.min(started+100000,Date.now()+14000))))}catch{console.warn("[keel] entry_quote_lane failed")}
      try { console.info("[keel] entry_scan",JSON.stringify(await scanEntries(db))); }
      catch { console.error("[keel] entry_scan failed"); }
    });
    if("failed" in result && result.failed?.length)throw new HttpError(503,"Post-poll stage failed",{failed:result.failed,completed:result.completed,deferred:result.deferred,partial:result.partial});
    return result;
  });
}
