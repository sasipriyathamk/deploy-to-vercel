import { HttpError, withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";
import { createNote, deleteNote, listNotes, parseType, updateNote } from "@/lib/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const idOf = (u: URL) => {
  const n = Number(u.searchParams.get("id"));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "bad note id");
  return n;
};
const body = async (r: Request): Promise<Record<string, unknown>> => { try { const b = await r.json(); return b && typeof b === "object" ? b : {}; } catch { return {}; } };

/** GET ?type=wallet|token&target=ID → notes. Reads are open like every Keel page; writes need the passcode. */
export async function GET(request: Request) {
  const u = new URL(request.url);
  return withDb((db) => listNotes(db, parseType(u.searchParams.get("type")), u.searchParams.get("target") ?? ""));
}
export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const b = await body(request);
  return withDb((db) => createNote(db, b));
}
export async function PATCH(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  const b = await body(request);
  return withDb((db) => updateNote(db, idOf(new URL(request.url)), b));
}
export async function DELETE(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb((db) => deleteNote(db, idOf(new URL(request.url))));
}
