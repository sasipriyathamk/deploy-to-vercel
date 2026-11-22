import { NextResponse } from "next/server";
import { unauthorized, withDb } from "@/lib/http";
import { signalsAuthorized } from "@/lib/signals/auth";
import { positionsSummary } from "@/lib/signals/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  if (!signalsAuthorized(request)) return unauthorized();
  return withDb((db) => positionsSummary(db));
}
