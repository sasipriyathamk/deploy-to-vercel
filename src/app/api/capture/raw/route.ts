import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { appSessionAuthorized } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Raw (lean) payload one source returned for one snapshot, or the Helius once-trace. */
export async function GET(request: Request) {
  if (!(await appSessionAuthorized(request))) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const url = new URL(request.url);
  const id = Number(url.searchParams.get("snapshot"));
  const source = url.searchParams.get("source") ?? "";
  const mint = url.searchParams.get("mint") ?? "";
  const db = await getDb();
  if (source === "helius_once" && mint) {
    const row = asRows<{ raw: unknown; parsed: unknown; reason: unknown; status: unknown }>(await db.execute(sql`SELECT status, reason, parsed, raw FROM capture_once WHERE mint = ${mint}`))[0];
    return NextResponse.json(row ?? { error: "not found" }, { status: row ? 200 : 404 });
  }
  if (!Number.isFinite(id) || !/^[a-z_]+$/.test(source)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const row = asRows<{ raw: unknown; parsed: unknown; status: unknown; reason: unknown; http_status: unknown; fetched_at: unknown }>(
    await db.execute(sql`SELECT status, http_status, reason, fetched_at, parsed, raw FROM capture_sources WHERE snapshot_id = ${id} AND source = ${source}`),
  )[0];
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ...row, raw: row.raw ?? "(raw pruned — parsed values above are kept)" });
}
