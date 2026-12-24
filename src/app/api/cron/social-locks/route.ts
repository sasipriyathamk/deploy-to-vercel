import { cronAuthorized, runCronMaybeInBackground, unauthorized } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { runAutoSocialLocks } from "@/lib/social-research/auto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
export const preferredRegion = "sin1";

/** Automatic social research for every new lock / relock (idempotent, 100/day cap, 10m per-mint cooldown). */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  if (process.env.AUTO_SOCIAL_DISABLED === "1") return Response.json({ skipped: "disabled" });
  const url = new URL(request.url);
  const mintParam = url.searchParams.get("mint")?.trim() || null;
  if (mintParam && !isSolanaAddress(mintParam)) {
    return Response.json({ ok: false, error: "bad_mint" }, { status: 400 });
  }
  return runCronMaybeInBackground(request, (db) => runAutoSocialLocks(db, { mint: mintParam }));
}
