import { withDb } from "@/lib/http";
import { writeDenied } from "@/lib/write-auth";
import { exportNotes } from "@/lib/notes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** All notes as JSON for reviews (target, topic, tag, verified, text, image URLs). Needs the passcode or Bearer CRON_SECRET. */
export async function GET(request: Request) {
  const denied = writeDenied(request);
  if (denied) return denied;
  return withDb((db) => exportNotes(db, new URL(request.url).origin));
}
