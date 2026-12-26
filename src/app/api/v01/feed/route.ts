import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { loadV01Feed } from "@/lib/v01/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const rawTab = url.searchParams.get("tab");
    const tab =
      rawTab === "locked" || rawTab === "intel" || rawTab === "below5k" ? rawTab : "active";
    const q = url.searchParams.get("q") ?? "";
    const minConf = Number(url.searchParams.get("conf") ?? 0);
    const freshOnly = url.searchParams.get("fresh") === "1";
    const limit = Number(url.searchParams.get("limit") ?? 80);

    const db = await getDb();
    const data = await loadV01Feed(db, { tab, q, minConf, freshOnly, limit });
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load Pipzo V0.1 feed";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
