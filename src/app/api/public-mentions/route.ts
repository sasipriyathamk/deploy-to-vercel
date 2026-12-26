import { writeDenied } from "@/lib/write-auth";
import { HttpError, withDb } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { refreshMentions } from "@/lib/socials/mention-store";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const key = process.env.MONID_API_KEY?.trim();
    if (!key) throw new HttpError(503, "Public mentions search is not enabled.");
    const mint = new URL(request.url).searchParams.get("mint");
    if (!mint || !isSolanaAddress(mint)) throw new HttpError(400, "Invalid token mint.");
    return refreshMentions(db, key, mint);
  });
}
