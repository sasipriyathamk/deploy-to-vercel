import { quarantinedPeak, atLockGMGN } from "@/lib/conf80/integrity";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";

const columns = ["origin", "mint", "symbol", "locked_at", "entry_confidence", "entry_price_usd", "entry_mcap_usd", "entry_liq_usd", "entry_safety", "entry_momentum", "entry_flow", "milestone_known", "hit_2x_at", "peak_mcap_usd", "peak_at", "last_updated_at"] as const;

function cell(value: unknown) {
  if (value == null) return "";
  const text = value instanceof Date ? value.toISOString() : String(value);
  // Quote token metadata and block spreadsheet formula interpretation.
  const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

let cache: { until: number; data: Promise<string> } | null = null;
function exportEvents() {
  const now = Date.now();
  if (cache && cache.until > now) return cache.data;
  const data = getDb().then(async db => {
    const result = await db.execute(sql`
      SELECT DISTINCT ON (p.mint,p.locked_at) p.origin,p.mint,p.symbol,p.locked_at,
        p.entry_confidence,p.entry_price_usd,p.entry_mcap_usd,p.entry_liq_usd,
        CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_safety END AS entry_safety,CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_momentum END AS entry_momentum,CASE WHEN ${sql.raw(atLockGMGN)} THEN c.entry_flow END AS entry_flow,
        CASE WHEN e.body IS NULL THEN true ELSE e.body ? 'hit_2x_at' END milestone_known,
        p.hit_2x_at,p.peak_mcap_usd,p.peak_at,p.last_updated_at
      FROM keel_archive.lock_proof p
      LEFT JOIN keel_archive.evidence e ON e.kind='conf80_locks' AND e.origin=p.origin AND e.mint=p.mint
      LEFT JOIN public.conf80_locks c ON c.mint=p.mint AND c.locked_at=p.locked_at
      WHERE p.locked_at <= now() AND NOT ${sql.raw(quarantinedPeak("p"))}
      ORDER BY p.mint,p.locked_at,milestone_known DESC,p.last_updated_at DESC NULLS LAST,p.origin
    `);
    const rows = asRows<Record<string, unknown>>(result);
    return "\uFEFF"+[columns.join(","), ...rows.map(row => columns.map(col => cell(row[col])).join(","))].join("\r\n");
  }).catch(error => { if (cache?.data === data) cache = null; throw error; });
  cache = { until: now + 300000, data };
  return data;
}
export async function GET() {
  try {
    return new Response(await exportEvents(), { headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="keel-all-lock-events.csv"',
      "Cache-Control": "private, no-store",
    } });
  } catch {
    return new Response("Historical evidence is temporarily unavailable.", { status: 503 });
  }
}
