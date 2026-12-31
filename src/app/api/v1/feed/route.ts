import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import {loadV1PublicFeed,type HistoricalFilter,type PublicObservationFilter} from "@/lib/v1/public-observations";
import {LABELS} from "@/lib/ui/observation-labels";
import {legacyFeedLimit,legacyMinConf,legacySearch} from "@/lib/ui/legacy-feed-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(request: Request) {
  const sp = new URL(request.url).searchParams;
  const tabRaw = sp.get("tab") ?? "active";
  const tab = (["active", "locked", "intel", "below5k"].includes(tabRaw) ? tabRaw : "active") as
    | "active"
    | "locked"
    | "intel"
    | "below5k";
  const historicalRaw=sp.get("historical")??sp.get("verdict")??"all",phaseRaw=sp.get("phase")??"all",observationRaw=sp.get("observation")??"all";
  if(!["all","STRONG","not_recorded","unavailable"].includes(historicalRaw)||phaseRaw!=="all"||!["all","Unavailable",...LABELS].includes(observationRaw))return NextResponse.json({error:"Old synthesized verdict/phase filters are not live observations. Filter historical=STRONG|not_recorded|unavailable|all and observation by factual label.",observations:LABELS},{status:400});
  const historical=historicalRaw as HistoricalFilter,observation=observationRaw as PublicObservationFilter;
  const q = legacySearch(sp.get("q"));
  const minConf = legacyMinConf(sp.get("minConf"));
  const freshOnly = sp.get("fresh") === "1";
  const limit = legacyFeedLimit(sp.get("limit"),120);

  try {
    const db = await getDb();
    const data = await loadV1PublicFeed(db, { tab, historical, observation, q, minConf, freshOnly, limit,readOnly:true });
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: "Feed unavailable" },
      { status: 500 },
    );
  }
}
