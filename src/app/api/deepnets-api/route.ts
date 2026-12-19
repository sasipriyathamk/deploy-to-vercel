import { writeDenied } from "@/lib/write-auth";
import { HttpError, withDb } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { isDeepnetsEndpoint } from "@/lib/deepnets-api/types";
import { reserveDeepnetsRead, saveDeepnetsResult, markDeepnetsFailed } from "@/lib/deepnets-api/store";
import { fetchDeepnetsPaid, deepnetsEnabled } from "@/lib/deepnets-api/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";
export const maxDuration = 60;

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const mint = url.searchParams.get("mint")?.trim() ?? "";
  const endpoint = url.searchParams.get("endpoint");
  if (!isSolanaAddress(mint) || !isDeepnetsEndpoint(endpoint)) {
    return Response.json({ error: "Invalid mint or unsupported endpoint." }, { status: 400 });
  }
  return withDb(async db => {
    if (!deepnetsEnabled()) throw new HttpError(503, "Deepnets payment wallet is not configured.");
    const reservation = await reserveDeepnetsRead(db, mint, endpoint);
    if (reservation.kind === "cached") return { report: reservation.report, cached: true };
    if (reservation.kind !== "reserved") throw new HttpError(429,
      reservation.kind === "budget" ? "Daily Deepnets budget exhausted." : "This endpoint was recently attempted. Try again in 30 minutes.");
    try {
      const payload = await fetchDeepnetsPaid(mint, endpoint);
      const report = await saveDeepnetsResult(db, reservation.id, endpoint, payload);
      return { report, cached: false };
    } catch {
      // No automatic resubmission: a timed out settlement might already have charged the wallet.
      await markDeepnetsFailed(db, reservation.id, "Provider request or persistence failed. Settlement may be uncertain.").catch(() => {});
      throw new HttpError(502, "Deepnets request failed. No automatic retry; check the payment wallet before trying again.");
    }
  });
}
