import { locked, allLocks } from "@/lib/desk/read";
import { orders, type Order, windows, filters, score } from "@/lib/desk/model";
export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const size = Number(p.get("limit") ?? 50),
    offset = Number(p.get("offset") ?? 0),
    date = p.get("day") ?? "";
  const filter = p.get("filter") ?? "Everyone",
    order = p.get("order") ?? "at";
  if (
    !Object.hasOwn(orders, order) ||
    !filters.includes(filter) ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > 50 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (date && !windows.includes(date) && !/^\d{4}-\d\d-\d\d$/.test(date))
  )
    return new Response(null, { status: 400 });
  try {
    const result =
      p.get("summary") === "1"
        ? { rows: (await allLocks()).map((t) => score(t)) }
        : await locked(offset, size, date, filter, order as Order);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Lock data unavailable" }, { status: 503 });
  }
}
