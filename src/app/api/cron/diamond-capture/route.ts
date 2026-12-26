import { sql } from "drizzle-orm";
import { captureDiamond,errorCode } from "@/lib/diamond/journal";
import { asRows } from "@/lib/db/rows";
import { cronAuthorized,runCronMaybeInBackground,unauthorized } from "@/lib/http";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;

/** Capture independently of the price/candle deadline. No market provider calls.
 * The existing live job kicks this route after prices; a 3-minute lease
 * bounds DB work even if several pipeline routes kick live concurrently.
 */
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  if(process.env.VERCEL_ENV!=="production")return Response.json({skipped:"production only"});
  return runCronMaybeInBackground(request,async db=>{
    const lease=asRows(await db.execute(sql`INSERT INTO pipeline_runs(route,started_at,finished_at)
      VALUES('diamond-capture',now(),NULL)
      ON CONFLICT(route) DO UPDATE SET started_at=now(),finished_at=NULL
      WHERE pipeline_runs.started_at<now()-interval '3 minutes'
      RETURNING route`));
    if(!lease.length)return {skipped:"lease"};
    try{
      const result=await captureDiamond(db);
      console.info("[diamond] capture completed",result);
      return result;
    }catch(error){
      console.warn("[diamond] capture worker failed",errorCode(error));
      return {failed:errorCode(error)};
    }finally{
      await db.execute(sql`UPDATE pipeline_runs SET finished_at=now() WHERE route='diamond-capture'`);
    }
  });
}
