import { after, NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { refreshIntelLive } from "@/lib/intel/capture";
import { liveFromCards, loadIntelCards } from "@/lib/intel/load";
import type { IntelLiveResponse } from "@/lib/intel/types";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const FRESH_MS = 25_000;
let lastCandleKick = 0;

/**
 * Keel Intel poll: live fields only (current MC, peak, liquidity, wallet count). Names, images and the frozen entry
 * never travel here. If prices are older than ~25s it refreshes them first (one batched DexScreener call per 30).
 */
export async function GET(request: Request) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const db = await getDb();
    let cards = await loadIntelCards(db);
    const newest = cards.reduce((m, c) => Math.max(m, c.ob ?? 0), 0);
    if (cards.length > 0 && newest < Date.now() - FRESH_MS) {
      await refreshIntelLive(db, { maxOhlcv: 0, deadline: Date.now() + 8_000 });
      cards = await loadIntelCards(db);
      if (Date.now() - lastCandleKick > 30_000) {
        lastCandleKick = Date.now();
        after(async () => {
          try {
            await refreshIntelLive(await getDb(), { maxOhlcv: 2, deadline: Date.now() + 20_000 });
          } catch (error) {
            console.warn("[keel] intel candle kick", error instanceof Error ? error.message.slice(0, 120) : "failed");
          }
        });
      }
    }
    const body: IntelLiveResponse = { now: Date.now(), rows: liveFromCards(cards) };
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("[keel] intel", error instanceof Error ? error.message.slice(0, 160) : error);
    return NextResponse.json({ error: "Keel Intel failed." }, { status: 500 });
  }
}
