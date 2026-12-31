import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { legacySearch } from "@/lib/ui/legacy-feed-scope";
import { writeDenied } from "@/lib/write-auth";
import {
  loadSelectedWallets,
  removeSelectedWallet,
  searchAvailableWallets,
  setSelectedWalletEnabled,
  upsertSelectedWallet,
} from "@/lib/v01/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const q = legacySearch(url.searchParams.get("q"));
    const db = await getDb();
    const [selected, available] = await Promise.all([
      loadSelectedWallets(db, { includeLegacyBuyCount: false }),
      searchAvailableWallets(db, q, 36),
    ]);
    return NextResponse.json({ selected, available: available.slice(0, 35), scope: { query: q, limit: 35, capped: available.length > 35, asOf: Date.now(), buyerCount: "not_loaded" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const msg = "Failed to load wallets";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  try {
    const body = (await request.json()) as { address?: string; label?: string; notes?: string };
    const address = String(body.address ?? "").trim();
    if (!isSolanaAddress(address)) {
      return NextResponse.json({ error: "Invalid Solana wallet address." }, { status: 400 });
    }
    const db = await getDb();
    const wallet = await upsertSelectedWallet(db, address, body.label, body.notes);
    const selected = await loadSelectedWallets(db, { includeLegacyBuyCount: false });
    return NextResponse.json({ wallet, selected });
  } catch (err) {
    const msg = "Failed to add wallet";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  try {
    const body = (await request.json()) as { address?: string; enabled?: boolean };
    const address = String(body.address ?? "").trim();
    if (!isSolanaAddress(address) || typeof body.enabled !== "boolean") {
      return NextResponse.json({ error: "Provide valid address and boolean enabled." }, { status: 400 });
    }
    const db = await getDb();
    const updated = await setSelectedWalletEnabled(db, address, body.enabled);
    if (!updated) return NextResponse.json({ error: "Wallet not in Pipzo V0.1 selection." }, { status: 404 });
    const selected = await loadSelectedWallets(db, { includeLegacyBuyCount: false });
    return NextResponse.json({ selected });
  } catch (err) {
    const msg = "Failed to update wallet";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  try {
    const url = new URL(request.url);
    const address = (url.searchParams.get("address") ?? "").trim();
    if (!isSolanaAddress(address)) {
      return NextResponse.json({ error: "Invalid Solana wallet address." }, { status: 400 });
    }
    const db = await getDb();
    const removed = await removeSelectedWallet(db, address);
    if (!removed) return NextResponse.json({ error: "Wallet not found in Pipzo V0.1 selection." }, { status: 404 });
    const selected = await loadSelectedWallets(db, { includeLegacyBuyCount: false });
    return NextResponse.json({ selected });
  } catch (err) {
    const msg = "Failed to remove wallet";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
