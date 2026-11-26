import { NextResponse } from "next/server";
import { cronAuthorized, unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sandwich / wallet-follow scanner is fully stopped. No Helius calls. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return unauthorized();
  return NextResponse.json({ ok: true, disabled: true });
}
