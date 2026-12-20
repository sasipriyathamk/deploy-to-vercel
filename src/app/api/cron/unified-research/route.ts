import { cronAuthorized,runCronMaybeInBackground,unauthorized } from "@/lib/http";
import { runResearchCollection } from "@/lib/research/collection";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=100;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  if(process.env.RESEARCH_DISABLED==="1")return Response.json({skipped:"disabled"});
  if(process.env.VERCEL_ENV!=="production")return Response.json({skipped:"production only"});
  return runCronMaybeInBackground(request,async db=>{
    const result=await runResearchCollection(db);
    console.info("Unified research collection",result);
    return result;
  });
}
