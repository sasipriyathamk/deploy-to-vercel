import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { sql } from "drizzle-orm";
import { asRows } from "@/lib/db/rows";
import { isSolanaAddress } from "@/lib/logic/address";
import { readCache } from "@/lib/fomo/theses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** FOMO thesis log for one stored token. Read-only; shared queue cache only; never calls FOMO on page view. */
export async function GET(_req: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ ok: false, reason: "bad_mint" }, { status: 400 });
  const db = await getDb();
  const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT t.mint, c.locked_at FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint WHERE t.mint = ${mint}`))[0];
  if (!row) return NextResponse.json({ ok: false, reason: "not_found" }, { status: 404 });
  const lockAt = row.locked_at ? new Date(String(row.locked_at)).getTime() : null;
  const log = await readCache(db, mint);
  return NextResponse.json(log ? {ok:true, stale:Date.now()-log.fetchedAt>10*60_000, cached:true, ...log, lockAt} : {ok:false, reason:"queued",lockAt}, {headers:{"cache-control":"no-store"}});
}
