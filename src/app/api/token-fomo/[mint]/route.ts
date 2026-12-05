import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { sql } from "drizzle-orm";
import { asRows } from "@/lib/db/rows";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadThesisLog } from "@/lib/fomo/theses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** FOMO thesis log for one stored token. Read-only; cached 10 min in fomo_cache; fails soft. */
export async function GET(_req: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ ok: false, reason: "bad_mint" }, { status: 400 });
  const db = await getDb();
  const row = asRows<Record<string, unknown>>(await db.execute(sql`SELECT t.mint, c.locked_at FROM tokens t LEFT JOIN conf80_locks c ON c.mint = t.mint WHERE t.mint = ${mint}`))[0];
  if (!row) return NextResponse.json({ ok: false, reason: "not_found" }, { status: 404 });
  const lockAt = row.locked_at ? new Date(String(row.locked_at)).getTime() : null;
  const r = await loadThesisLog(db, mint, lockAt != null && Number.isFinite(lockAt) ? lockAt : null);
  return NextResponse.json(r.ok ? { ok: true, stale: r.stale, cached: r.cached, ...r.log, lockAt } : { ok: false, reason: r.reason, lockAt }, { headers: { "cache-control": "no-store" } });
}
