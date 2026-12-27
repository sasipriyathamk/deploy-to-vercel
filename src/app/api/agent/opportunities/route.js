import { runnerReport } from "../../../../lib/research/runner.mjs";
import { unstable_cache } from "next/cache";
import { db } from "../../../../lib/store.mjs";
import { replaySql } from "../../../../lib/research/opportunities.mjs";
import { RESEARCH_POLICY_VERSION } from "../../../../lib/research/version.mjs";

export const dynamic = "force-dynamic";
const load = unstable_cache(async version => {
  const rows = await db(AbortSignal.timeout(3500))(replaySql,[version]);
  return { version, rows, at: Date.now() };
}, ["replay-v2"], {revalidate:300});

const runners = unstable_cache(() => db(AbortSignal.timeout(1800))(runnerReport), ["runner-study-v1"], {revalidate:60});

export async function GET() {
  if(process.env.KEEL_RESEARCH_ENABLED!=="1") return Response.json({disabled:true});
  try {
    const [data,study] = await Promise.all([load(RESEARCH_POLICY_VERSION),
      process.env.KEEL_RUNNER_SHADOW==="1" && process.env.KEEL_RESEARCH_MEMORY==="1"
        ? runners().catch(()=>null) : undefined]);
    return Response.json({...data,study},{headers:{"Cache-Control":"private, no-store"}});
  } catch {
    return Response.json({error:"Unavailable"},{status:503});
  }
}
