import { HttpError, withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";
import { addFile, MAX_FILE_BYTES } from "@/lib/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST multipart: note=<id>, file=<image>. PNG/JPG/WebP, max 4 MB (Vercel caps request bodies at 4.5 MB). */
export async function POST(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb(async (db) => {
    const form = await request.formData().catch(() => null);
    const noteId = Number(form?.get("note"));
    const file = form?.get("file");
    if (!Number.isInteger(noteId) || noteId <= 0) throw new HttpError(400, "bad note id");
    if (!(file instanceof Blob)) throw new HttpError(400, "No file.");
    if (file.size > MAX_FILE_BYTES) throw new HttpError(413, "Image is over 4 MB.");
    return addFile(db, noteId, new Uint8Array(await file.arrayBuffer()));
  });
}
