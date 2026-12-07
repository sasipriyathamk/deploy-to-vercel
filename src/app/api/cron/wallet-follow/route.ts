import { after, NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { cronAuthorized, unauthorized, withDb } from "@/lib/http";
import { runWalletFollow } from "@/lib/walletFollow/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Separate wallet-follow tick: own function, own budget. Never touches the main poll.
 * Default: respond at once and run in the background of this invocation. `?sync=1` waits and returns the result.
 */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  const started = Date.now();
  if (new URL(request.url).searchParams.get("sync") === "1") return withDb((db) => runWalletFollow(db, started));
  after(async () => {
    try {
      await runWalletFollow(await getDb(), started);
    } catch {
      console.warn("[wallet-follow] background run failed");
    }
  });
  return NextResponse.json({ ok: true, started: true });
}
