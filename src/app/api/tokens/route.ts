import { withDb } from "@/lib/http";
import { tokenTable } from "@/lib/tokens/table";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return withDb((db) => tokenTable(db));
}
