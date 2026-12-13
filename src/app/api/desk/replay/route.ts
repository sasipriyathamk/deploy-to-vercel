import { getDb } from "@/lib/db";
import { daily } from "@/lib/desk/evidence";
import { day } from "@/lib/desk/model";
export const preferredRegion = "sin1";
const cache = new Map<
  string,
  { until: number; data: ReturnType<typeof daily> }
>();
export async function GET(req: Request) {
  const date = new URL(req.url).searchParams.get("day") ?? "",
    now = Date.now();
  if (
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > day(now)
  )
    return new Response(null, { status: 400 });
  let entry = cache.get(date);
  if (!entry || entry.until <= now) {
    if (cache.size >= 12) cache.delete(cache.keys().next().value!);
    entry = {
      until: now + 60000,
      data: getDb().then((db) => daily(db, date, now)),
    };
    cache.set(date, entry);
  }
  try {
    return Response.json(
      { at: entry.until - 60000, rows: await entry.data },
      { headers: { "Cache-Control": "private,max-age=30" } },
    );
  } catch {
    if (cache.get(date) === entry) cache.delete(date);
    return new Response(null, { status: 503 });
  }
}
