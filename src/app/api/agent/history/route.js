import { db, loadHistory } from "../../../../lib/store.mjs";
export const dynamic = "force-dynamic";
export async function GET(req) {
  if (!process.env.DATABASE_URL) {
    return Response.json({ items: [], total: 0, limit: 50, offset: 0, hasMore: false });
  }
  const { searchParams } = new URL(req.url);
  const type = searchParams.get("type") === "exits" ? "exits" : "events";
  const kind = searchParams.get("kind") || "All";
  const limit = Number(searchParams.get("limit") || 50);
  const offset = Number(searchParams.get("offset") || 0);
  try {
    const data = await loadHistory(db(), { type, kind, limit, offset });
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("Agent history query failed", e?.code || "db");
    return Response.json({ error: "History unavailable" }, { status: 503 });
  }
}
