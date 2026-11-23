import { after } from "next/server";
import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { runCron } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  // Wallet-follow runs as its own function invocation (own 60s budget) after the main poll has
  // responded, so its failures or slowness can never affect the main poll.
  after(async () => {
    try {
      const url = new URL("/api/cron/wallet-follow", request.url);
      const auth = request.headers.get("authorization");
      await fetch(url, { headers: auth ? { authorization: auth } : {}, cache: "no-store", signal: AbortSignal.timeout(10_000) });
    } catch {
      console.warn("[keel] wallet-follow trigger failed");
    }
  });
  return runCronMaybeInBackground(request, (db) => runCron(db, "poll"));
}
