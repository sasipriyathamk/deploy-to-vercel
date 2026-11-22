import { NextResponse } from "next/server";
import { HttpError, unauthorized, withDb } from "@/lib/http";
import { signalsAuthorized } from "@/lib/signals/auth";
import { listSignals } from "@/lib/signals/read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  if (!signalsAuthorized(request)) return unauthorized();
  const p = new URL(request.url).searchParams;
  return withDb(async (db) => {
    try {
      return await listSignals(db, { since: p.get("since"), before: p.get("before"), type: p.get("type"), limit: p.get("limit") });
    } catch (error) {
      if (error instanceof Error && /^bad /.test(error.message)) throw new HttpError(400, `Invalid ${error.message.slice(4)} parameter.`);
      throw error;
    }
  });
}
