import { writeDenied } from "@/lib/write-auth";
import { HttpError, withDb } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { fetchSocialResearch } from "@/lib/social-research/run";

export const preferredRegion = "sin1";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Manual social research for one token. Display only. Passcode-gated, 10-minute cooldown, 100 fetches a day. */
export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const key = process.env.MONID_API_KEY?.trim();
    if (!key) throw new HttpError(503, "Social research is not enabled.");
    const mint = new URL(request.url).searchParams.get("mint");
    if (!mint || !isSolanaAddress(mint)) throw new HttpError(400, "Invalid token mint.");
    return fetchSocialResearch(db, key, mint, { includePump: new URL(request.url).searchParams.get("pump") === "1", includeTavily: new URL(request.url).searchParams.get("tavily") === "1" });
  });
}
