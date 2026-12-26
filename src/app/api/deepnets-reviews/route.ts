import { invalidateDegen } from "@/lib/degen/read";
import { invalidate } from "@/lib/desk/read";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { appSessionAuthorized } from "@/lib/session";
import { insertDeepnetsReview } from "@/lib/ui/deepnets-data";
import { isDnStatus, type DnStatus } from "@/lib/ui/deepnets";
import { writeDenied } from "@/lib/write-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

import { NOTE_MAX } from "@/lib/ui/deepnets-report";

function parsePct(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) return null;
  return n;
}

/** Insert-only Deepnets review. A second write for the same mint returns 409. */
export async function POST(request: Request) {
  if (!(await appSessionAuthorized(request))) {
    const denied = writeDenied(request);
    if (denied) return denied;
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const mint = typeof body.mint === "string" ? body.mint.trim() : "";
  if (!isSolanaAddress(mint)) return NextResponse.json({ ok: false, reason: "bad_mint" }, { status: 400 });
  if (!isDnStatus(body.status)) return NextResponse.json({ ok: false, reason: "bad_status" }, { status: 400 });
  const status = body.status as DnStatus;

  let walletSupplyPct: number | null = parsePct(body.wallet_supply_pct ?? body.walletSupplyPct);
  if (status === "clean") {
    walletSupplyPct = null;
  } else {
    if (walletSupplyPct == null || walletSupplyPct < 0 || walletSupplyPct > 100) {
      return NextResponse.json({ ok: false, reason: "wallet_supply_pct_required" }, { status: 400 });
    }
    walletSupplyPct = Math.round(walletSupplyPct * 10) / 10;
  }

  const liqRaw = body.safe_liquidity ?? body.safeLiquidity;
  if (typeof liqRaw !== "boolean") {
    return NextResponse.json({ ok: false, reason: "safe_liquidity_required" }, { status: 400 });
  }

  const noteRaw = typeof body.note === "string" ? body.note.trim() : "";
  if (noteRaw.length > NOTE_MAX) return NextResponse.json({ ok: false, reason: "note_too_long" }, { status: 400 });

  const db = await getDb();
  const result = await insertDeepnetsReview(db, {
    mint,
    status,
    walletSupplyPct,
    safeLiquidity: liqRaw,
    note: noteRaw || null,
  });
  invalidate();
  invalidateDegen();
  if (!result.ok) {
    return NextResponse.json({ ok: false, reason: "already_saved", review: result.existing }, { status: 409 });
  }
  return NextResponse.json({ ok: true, review: result.review }, { status: 201, headers: { "cache-control": "no-store" } });
}
