import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/index";
import { withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";
import { deleteFile, getFile } from "@/lib/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "bad id" }, { status: 400 });
  const f = await getFile(await getDb(), id);
  if (!f) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(Buffer.from(f.data), { headers: { "content-type": f.mime, "cache-control": "private, max-age=86400, immutable", "x-content-type-options": "nosniff" } });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const id = Number((await params).id);
  return withDb((db) => deleteFile(db, id));
}
