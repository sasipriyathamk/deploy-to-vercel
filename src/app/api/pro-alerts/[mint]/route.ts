import { HttpError, withDbCached } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadProAlert } from "@/lib/pro-alerts/store";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  return withDbCached(async (db) => {
    if (!isSolanaAddress(mint)) throw new HttpError(400, "Enter a valid Solana mint.");
    const alert = await loadProAlert(db, mint);
    if (!alert) throw new HttpError(404, "No PRO Suggested Alert for this token.");
    return { alert };
  });
}
