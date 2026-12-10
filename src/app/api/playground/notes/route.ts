import { sql } from "drizzle-orm";
import { asRows } from "@/lib/db/rows";
import { HttpError, withDb } from "@/lib/http";
import { createNote, deleteNote, updateNote, type Note } from "@/lib/notes";
import { invalidatePlayground } from "@/lib/playground/load";
import { PLAYGROUND_BOARD, type PlayNote } from "@/lib/playground/model";
import { writeDenied } from "@/lib/write-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function pub(n: Note, scope: "token" | "board"): PlayNote {
  return {
    id: n.id,
    scope,
    mint: scope === "board" ? null : n.target,
    body: n.body,
    tag: n.tag,
    topic: n.topic,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
  };
}

function scopeOf(target: string): "token" | "board" {
  return target === PLAYGROUND_BOARD ? "board" : "token";
}

async function tokenNote(db: Parameters<Parameters<typeof withDb>[0]>[0], id: number): Promise<{ target: string }> {
  const row = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT target_type, target_id FROM keel_notes WHERE id = ${id}`))[0];
  if (!row || row.target_type !== "token") throw new HttpError(404, "Note not found.");
  return { target: String(row.target_id) };
}

export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const b = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!b) throw new HttpError(400, "Missing note.");
    const scope = b.scope === "board" ? "board" : "token";
    const id = scope === "board" ? PLAYGROUND_BOARD : b.mint;
    const note = await createNote(db, { type: "token", id, body: b.body, topic: b.topic ?? null, tag: b.tag ?? null, verified: false });
    invalidatePlayground();
    return { note: pub(note, scope) };
  });
}

export async function PATCH(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const b = await request.json().catch(() => null) as Record<string, unknown> | null;
    const id = Number(b?.id);
    if (!b || !Number.isInteger(id)) throw new HttpError(400, "Missing note.");
    const owned = await tokenNote(db, id);
    const note = await updateNote(db, id, { body: b.body, topic: b.topic, tag: b.tag });
    invalidatePlayground();
    return { note: pub(note, scopeOf(owned.target)) };
  });
}

export async function DELETE(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const b = await request.json().catch(() => null) as Record<string, unknown> | null;
    const id = Number(b?.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Missing note.");
    await tokenNote(db, id);
    const result = await deleteNote(db, id);
    invalidatePlayground();
    return result;
  });
}
