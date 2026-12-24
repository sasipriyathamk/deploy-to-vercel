import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { runScheduledTokenAi } from "@/lib/ai/token-ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export const preferredRegion = "sin1";

/** Scheduled token-page AI verdict/story refresh for recently locked/active tokens (stale >3h, capped for free tier & daily budget). */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  if (process.env.TOKEN_AI_CRON_DISABLED === "1") return Response.json({ skipped: "disabled" });
  const url = new URL(request.url);
  const mintParam = url.searchParams.get("mint")?.trim() || null;
  if (mintParam && !isSolanaAddress(mintParam)) {
    return Response.json({ ok: false, error: "bad_mint" }, { status: 400 });
  }
  return runCronMaybeInBackground(request, (db) => runScheduledTokenAi(db, { mint: mintParam }));
}
