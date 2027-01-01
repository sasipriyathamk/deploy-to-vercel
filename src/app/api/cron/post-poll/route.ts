import { after } from "next/server";
import { scanEntries } from "@/lib/signals/store";
import { cronAuthorized, unauthorized, withDb, HttpError } from "@/lib/http";
import { runPostPoll } from "@/lib/post-poll";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";
export const maxDuration = 120;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  return withDb(async db=>{
    const result=await runPostPoll(db);
    if (!("skipped" in result)) after(async()=>{
      try { console.info("[keel] entry_scan",JSON.stringify(await scanEntries(db))); }
      catch { console.error("[keel] entry_scan failed"); }
    });
    if("failed" in result && result.failed?.length)throw new HttpError(503,"Post-poll stage failed",{failed:result.failed,completed:result.completed,deferred:result.deferred,partial:result.partial});
    return result;
  });
}
