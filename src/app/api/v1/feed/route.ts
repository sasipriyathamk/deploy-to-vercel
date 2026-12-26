import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { loadV1Feed } from "@/lib/v1/data";
import type { V1RunPhase, V1VerdictTier } from "@/lib/v1/types";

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
  const verdictRaw = sp.get("verdict") ?? "all";
  const verdict = (["STRONG", "WATCH", "CAUTIOUS", "AVOID", "all"].includes(verdictRaw) ? verdictRaw : "all") as
    | V1VerdictTier
    | "all";
  const phaseRaw = sp.get("phase") ?? "all";
  const phase = ([
    "early_first_leg",
    "pullback_dip",
    "reclaim",
    "new_high",
    "distribution",
    "dead_bleeding",
    "insufficient_data",
    "all",
  ].includes(phaseRaw)
    ? phaseRaw
    : "all") as V1RunPhase | "all";
  const q = sp.get("q") ?? undefined;
  const minConf = sp.get("minConf") ? Number(sp.get("minConf")) : undefined;
  const freshOnly = sp.get("fresh") === "1";
  const limit = sp.get("limit") ? Math.min(120, Math.max(10, Number(sp.get("limit")))) : 80;

  try {
    const db = await getDb();
    const data = await loadV1Feed(db, { tab, verdict, phase, q, minConf, freshOnly, limit });
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message.slice(0, 200) : "feed error" },
      { status: 500 },
    );
  }
}
