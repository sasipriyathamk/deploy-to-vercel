import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { runManualRefresh } from "@/lib/capture/worker";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Refresh button on the token page: one fresh multi-source snapshot (rate-limited per mint and per hour). */
export async function POST(request: Request) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  let mint = "";
  try {
    const body = (await request.json()) as { mint?: unknown };
    mint = typeof body.mint === "string" ? body.mint.trim() : "";
  } catch {
    mint = "";
  }
  if (!isSolanaAddress(mint)) return NextResponse.json({ error: "Invalid mint." }, { status: 400 });
  try {
    const db = await getDb();
    const out = await runManualRefresh(db, mint, Date.now() + 48_000);
    return NextResponse.json(out, { status: out.id == null ? 429 : 200 });
  } catch (error) {
    console.error("[keel] capture refresh", error instanceof Error ? error.message.slice(0, 160) : error);
    return NextResponse.json({ error: "Refresh failed." }, { status: 500 });
  }
}
