import { withDb } from "@/lib/http";
import { paperSummary } from "@/lib/paper/book";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Read-only paper book summary (like /api/tokens, supports the unauthenticated research UI). No secrets.
export async function GET() {
  return withDb((db) => paperSummary(db));
}
