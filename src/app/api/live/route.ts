import { after, NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { readLive } from "@/lib/live/read";
import { runLiveStep } from "@/lib/live/step";
import type { LiveResponse } from "@/lib/live/types";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Don't hit DexScreener for a set that was refreshed less than this long ago. */
const FRESH_MS = 25_000;
let lastCandleKick = 0;

/**
 * Light price endpoint polled by the locks page, token page and board.
 * Returns compact current/peak numbers; if the set's prices are older than ~25s it first refreshes them
 * (one batched DexScreener call per 30 tokens, cached), then kicks at most 2 candle reads after the response.
 */
export async function GET(request: Request) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") === "locks" ? "locks" : url.searchParams.get("scope") === "token" ? "token" : "board";
  const mint = url.searchParams.get("mint")?.trim() ?? "";
  if (scope === "token" && !isSolanaAddress(mint)) return NextResponse.json({ error: "Invalid mint." }, { status: 400 });
  try {
    const db = await getDb();
    let rows = await readLive(db, scope, mint);
    const newest = rows.reduce((m, r) => Math.max(m, r.at ?? 0), 0);
    const stale = scope === "token" ? (rows[0]?.at ?? 0) < Date.now() - FRESH_MS : newest < Date.now() - FRESH_MS;
    if (stale) {
      // Cheap path: prices only, inside the request. Universe tokens are refreshed; others just show their stored values.
      const mints = scope === "token" ? [mint] : undefined;
      await runLiveStep(db, { mints, priceOnly: true, deadline: Date.now() + 8_000 });
      rows = await readLive(db, scope, mint);
      if (Date.now() - lastCandleKick > 20_000) {
        lastCandleKick = Date.now();
        after(async () => {
          try {
            await runLiveStep(await getDb(), { mints, maxOhlcv: 2, deadline: Date.now() + 20_000 });
          } catch (error) {
            console.warn("[keel] live candle kick", error instanceof Error ? error.message.slice(0, 120) : "failed");
          }
        });
      }
    }
    const body: LiveResponse = { now: Date.now(), rows };
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("[keel] live", error instanceof Error ? error.message.slice(0, 160) : error);
    return NextResponse.json({ error: "Live data failed." }, { status: 500 });
  }
}
