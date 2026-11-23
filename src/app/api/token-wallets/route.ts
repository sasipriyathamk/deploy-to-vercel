import { NextResponse } from "next/server";
import { withDb } from "@/lib/http";
import { isSolanaAddress } from "@/lib/logic/address";
import { getTokenWallets } from "@/lib/gmgn/wallets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get("mint")?.trim() ?? "";
  if (!isSolanaAddress(mint)) {
    return NextResponse.json({ error: "That is not a Solana token address." }, { status: 400 });
  }
  return withDb((db) => getTokenWallets(db, mint));
}
