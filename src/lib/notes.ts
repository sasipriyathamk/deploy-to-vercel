/** Review notes (wallet or token). Display only: never read by scoring, Intel, Keelo or polling. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { HttpError } from "@/lib/http";

export const NOTE_TOPICS = ["conf/score", "safety", "momentum", "flow", "smart/KOL", "entry", "exit", "wallet behaviour", "other"] as const;
export const NOTE_TAGS = ["scam", "good", "watch"] as const;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp"];

export type NoteType = "wallet" | "token";
export type Note = { id: number; type: NoteType; target: string; body: string; verified: boolean; tag: string | null; topic: string | null; createdAt: number; updatedAt: number; files: { id: number; mime: string; bytes: number }[] };
export type NoteCount = { n: number; verified: number; lastVerifiedTag: string | null; lastAt: number | null };

export function parseType(v: unknown): NoteType {
  if (v === "wallet" || v === "token") return v;
  throw new HttpError(400, "type must be wallet or token");
}
function target(v: unknown): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < 20 || s.length > 64 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) throw new HttpError(400, "bad target id");
  return s;
}
function text(v: unknown, max: number, required = false): string | null {
  const s = typeof v === "string" ? v.trim().slice(0, max) : "";
  if (required && !s) throw new HttpError(400, "Write something first.");
  return s || null;
}
function topic(v: unknown): string | null {
  const s = text(v, 40);
  if (s && !(NOTE_TOPICS as readonly string[]).includes(s)) throw new HttpError(400, "unknown topic");
  return s;
}

const rowToNote = (r: Record<string, unknown>, files: Note["files"]): Note => ({
  id: Number(r.id), type: r.target_type as NoteType, target: String(r.target_id), body: String(r.body), verified: r.verified === true,
  tag: (r.tag as string) ?? null, topic: (r.topic as string) ?? null, createdAt: asDate(r.created_at)?.getTime() ?? 0, updatedAt: asDate(r.updated_at)?.getTime() ?? 0, files,
});

async function filesFor(db: AppDb, ids: number[]): Promise<Map<number, Note["files"]>> {
  const out = new Map<number, Note["files"]>();
  if (!ids.length) return out;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT id, note_id, mime, bytes FROM keel_note_files WHERE note_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) ORDER BY id`));
  for (const r of rows) {
    const k = Number(r.note_id);
    (out.get(k) ?? out.set(k, []).get(k)!).push({ id: Number(r.id), mime: String(r.mime), bytes: asNumber(r.bytes) ?? 0 });
  }
  return out;
}

export async function listNotes(db: AppDb, type: NoteType, id: string): Promise<Note[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM keel_notes WHERE target_type = ${type} AND target_id = ${target(id)} ORDER BY created_at DESC LIMIT 200`));
  const files = await filesFor(db, rows.map((r) => Number(r.id)));
  return rows.map((r) => rowToNote(r, files.get(Number(r.id)) ?? []));
}

/** Note count + verified count + tag of the latest verified note, for many targets in one query. */
export async function noteCounts(db: AppDb, type: NoteType, ids: string[]): Promise<Map<string, NoteCount>> {
  const out = new Map<string, NoteCount>();
  if (!ids.length) return out;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT target_id, count(*)::int AS n, count(*) FILTER (WHERE verified)::int AS v, max(created_at) AS last_at,
      (array_agg(COALESCE(tag, 'fact') ORDER BY created_at DESC) FILTER (WHERE verified))[1] AS vtag
    FROM keel_notes WHERE target_type = ${type} AND target_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) GROUP BY target_id`));
  for (const r of rows) out.set(String(r.target_id), { n: asNumber(r.n) ?? 0, verified: asNumber(r.v) ?? 0, lastVerifiedTag: (r.vtag as string) ?? null, lastAt: asDate(r.last_at)?.getTime() ?? null });
  return out;
}

export async function createNote(db: AppDb, b: Record<string, unknown>): Promise<Note> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`INSERT INTO keel_notes (target_type, target_id, body, verified, tag, topic)
    VALUES (${parseType(b.type)}, ${target(b.id)}, ${text(b.body, 4000, true)}, ${b.verified === true}, ${text(b.tag, 24)}, ${topic(b.topic)}) RETURNING *`))[0]!;
  return rowToNote(r, []);
}

export async function updateNote(db: AppDb, id: number, b: Record<string, unknown>): Promise<Note> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`UPDATE keel_notes SET
      body = COALESCE(${b.body !== undefined ? text(b.body, 4000, true) : null}, body),
      verified = COALESCE(${typeof b.verified === "boolean" ? b.verified : null}, verified),
      tag = CASE WHEN ${b.tag !== undefined} THEN ${text(b.tag, 24)} ELSE tag END,
      topic = CASE WHEN ${b.topic !== undefined} THEN ${b.topic !== undefined ? topic(b.topic) : null} ELSE topic END,
      updated_at = now()
    WHERE id = ${id} RETURNING *`))[0];
  if (!r) throw new HttpError(404, "Note not found.");
  return rowToNote(r, (await filesFor(db, [id])).get(id) ?? []);
}

export async function deleteNote(db: AppDb, id: number): Promise<{ deleted: boolean }> {
  const r = asRows(await db.execute(sql`DELETE FROM keel_notes WHERE id = ${id} RETURNING id`));
  return { deleted: r.length > 0 };
}

/** Magic-byte check so a renamed file can't pose as an image. */
export function sniffImage(buf: Uint8Array): string | null {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && String.fromCharCode(...buf.slice(0, 4)) === "RIFF" && String.fromCharCode(...buf.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export async function addFile(db: AppDb, noteId: number, buf: Uint8Array): Promise<{ id: number; mime: string; bytes: number }> {
  if (buf.length === 0) throw new HttpError(400, "Empty file.");
  if (buf.length > MAX_FILE_BYTES) throw new HttpError(413, "Image is over 4 MB.");
  const mime = sniffImage(buf);
  if (!mime) throw new HttpError(415, "Only PNG, JPG or WebP images.");
  const exists = asRows(await db.execute(sql`SELECT 1 FROM keel_notes WHERE id = ${noteId}`));
  if (!exists.length) throw new HttpError(404, "Note not found.");
  const r = asRows<Record<string, unknown>>(await db.execute(sql`INSERT INTO keel_note_files (note_id, mime, bytes, data) VALUES (${noteId}, ${mime}, ${buf.length}, ${Buffer.from(buf)}) RETURNING id`))[0]!;
  return { id: Number(r.id), mime, bytes: buf.length };
}

export async function getFile(db: AppDb, id: number): Promise<{ mime: string; data: Uint8Array } | null> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mime, data FROM keel_note_files WHERE id = ${id}`))[0];
  if (!r) return null;
  const d = r.data;
  const data = d instanceof Uint8Array ? d : typeof d === "string" && d.startsWith("\\x") ? Uint8Array.from(Buffer.from(d.slice(2), "hex")) : new Uint8Array();
  return { mime: String(r.mime), data };
}

export async function deleteFile(db: AppDb, id: number): Promise<{ deleted: boolean }> {
  return { deleted: asRows(await db.execute(sql`DELETE FROM keel_note_files WHERE id = ${id} RETURNING id`)).length > 0 };
}

/** Everything, for reviews. Symbols/labels joined for readability. */
export async function exportNotes(db: AppDb, origin: string) {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT n.*, w.label AS wallet_label, t.symbol AS token_symbol FROM keel_notes n
    LEFT JOIN wallets w ON n.target_type = 'wallet' AND w.address = n.target_id
    LEFT JOIN tokens t ON n.target_type = 'token' AND t.mint = n.target_id
    ORDER BY n.created_at DESC`));
  const files = await filesFor(db, rows.map((r) => Number(r.id)));
  return {
    exportedAt: new Date().toISOString(), count: rows.length,
    notes: rows.map((r) => ({
      id: Number(r.id), targetType: r.target_type, targetId: r.target_id, targetName: (r.wallet_label ?? r.token_symbol ?? null) as string | null,
      topic: r.topic ?? null, tag: r.tag ?? null, verified: r.verified === true, text: r.body,
      createdAt: asDate(r.created_at)?.toISOString() ?? null, updatedAt: asDate(r.updated_at)?.toISOString() ?? null,
      images: (files.get(Number(r.id)) ?? []).map((f) => `${origin}/api/notes/files/${f.id}`),
    })),
  };
}
