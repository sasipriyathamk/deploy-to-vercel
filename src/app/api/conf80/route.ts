import { withDb } from "@/lib/http";
import { conf80Summary } from "@/lib/conf80/book";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withDb((db) => conf80Summary(db));
}
