import { cronAuthorized,runCronMaybeInBackground,unauthorized } from "@/lib/http";
import { runResearchAi } from "@/lib/research/ai-worker";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  if(process.env.VERCEL_ENV!=="production"||process.env.RESEARCH_DISABLED==="1"||process.env.RESEARCH_AI_DISABLED==="1")return Response.json({skipped:"disabled or nonproduction"});
  return runCronMaybeInBackground(request,async db=>{const result=await runResearchAi(db);console.info("Research AI queue",result);return result;});
}
