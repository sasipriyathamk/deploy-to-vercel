import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { loadV01Feed } from "@/lib/v01/data";
import {legacyFeedLimit,legacyMinConf,legacySearch} from "@/lib/ui/legacy-feed-scope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const rawTab = url.searchParams.get("tab");
    const tab =
      rawTab === "locked" || rawTab === "intel" || rawTab === "below5k" ? rawTab : "active";
    const q = legacySearch(url.searchParams.get("q"));
    const minConf = legacyMinConf(url.searchParams.get("conf"));
    const freshOnly = url.searchParams.get("fresh") === "1";
    const limit = legacyFeedLimit(url.searchParams.get("limit"));

    const db = await getDb();
    const data = await loadV01Feed(db, { tab, q, minConf, freshOnly, limit,readOnly:true });
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    const msg = "Failed to load Pipzo V0.1 feed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
