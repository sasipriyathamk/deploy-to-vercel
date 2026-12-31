import { cronAuthorized,runCronMaybeInBackground,unauthorized } from "@/lib/http";
import { runPumpLockCollection } from "@/lib/research/pump-theses";
import { runResearchCollection } from "@/lib/research/collection";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=100;
export async function GET(request:Request){
  if(!cronAuthorized(request))return unauthorized();
  if(process.env.RESEARCH_DISABLED==="1")return Response.json({skipped:"disabled"});
  if(process.env.VERCEL_ENV!=="production")return Response.json({skipped:"production only"});
  return runCronMaybeInBackground(request,async db=>{
    const [fomo]=await Promise.allSettled([runResearchCollection(db)]);
    const [pump]=await Promise.allSettled([process.env.PUMPFOMO_AUTO_FALLBACK_ENABLED==="1"&&fomo.status==="fulfilled"?runPumpLockCollection(db,undefined,true):Promise.resolve({skipped:"paid fallback OFF or FOMO unavailable"})]);
    const result=fomo.status==="fulfilled"?fomo.value:{skipped:"FOMO research unavailable"};
    console.info("Unified research collection",result);
    const pumpResult=pump.status==="fulfilled"?pump.value:{skipped:"supplemental research unavailable"};
    console.info("PumpFOMO lock research",pumpResult);
    if(fomo.status==="rejected")throw fomo.reason;
    return {...result,pump:pumpResult};
  });
}

