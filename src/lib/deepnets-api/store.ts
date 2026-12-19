import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { DEEPNETS_CACHE_MINUTES, DEEPNETS_DAILY_LIMIT, type DeepnetsApiReport, type DeepnetsEndpoint } from "./types";

type Row = { endpoint: DeepnetsEndpoint; fetched_at: Date | string; payload: unknown };
function view(row: Row): DeepnetsApiReport {
  return { endpoint: row.endpoint, fetchedAt: new Date(row.fetched_at).toISOString(), payload: row.payload };
}

export async function loadDeepnetsApiReports(db: AppDb, mint: string) {
  const rows = asRows<Row>(await db.execute(sql`
    SELECT DISTINCT ON (endpoint) endpoint, fetched_at, payload
    FROM deepnets_api_attempts WHERE mint = ${mint} AND state = 'ok'
    ORDER BY endpoint, requested_at DESC, id DESC`));
  return rows.map(view);
}

type Reservation =
  | { kind: "cached"; report: DeepnetsApiReport }
  | { kind: "reserved"; id: string }
  | { kind: "cooldown" | "budget" };

export async function reserveDeepnetsRead(db: AppDb, mint: string, endpoint: DeepnetsEndpoint): Promise<Reservation> {
  return db.transaction(async tx => {
    // Serialize reservations across Vercel instances; never hold a DB transaction during external I/O.
    await tx.execute(sql`SELECT id FROM deepnets_api_budget_lock WHERE id = 1 FOR UPDATE`);
    const recent = asRows<Row & { state: string }>(await tx.execute(sql`
      SELECT state, endpoint, fetched_at, payload FROM deepnets_api_attempts
      WHERE mint = ${mint} AND endpoint = ${endpoint}
      AND requested_at >= now() - ${DEEPNETS_CACHE_MINUTES}::integer * interval '1 minute'
      ORDER BY requested_at DESC, id DESC LIMIT 1`))[0];
    if (recent?.state === "ok") return { kind: "cached", report: view(recent) };
    if (recent) return { kind: "cooldown" };
    const count = asRows<{ n: number | string }>(await tx.execute(sql`
      SELECT count(*) AS n FROM deepnets_api_attempts WHERE requested_at >= now() - interval '24 hours'`))[0];
    if (Number(count?.n ?? 0) >= DEEPNETS_DAILY_LIMIT) return { kind: "budget" };
    const row = asRows<{ id: string }>(await tx.execute(sql`
      INSERT INTO deepnets_api_attempts(mint,endpoint) VALUES (${mint},${endpoint}) RETURNING id`))[0];
    return { kind: "reserved", id: String(row.id) };
  });
}

export async function saveDeepnetsResult(db: AppDb, id: string, endpoint: DeepnetsEndpoint, payload: unknown): Promise<DeepnetsApiReport> {
  const row = asRows<Row>(await db.execute(sql`
    UPDATE deepnets_api_attempts SET state = 'ok', fetched_at = now(), payload = ${JSON.stringify(payload)}::jsonb
    WHERE id = ${id}::bigint AND state = 'pending'
    RETURNING endpoint,fetched_at,payload`))[0];
  if (!row || row.endpoint !== endpoint) throw new Error("Deepnets result was not saved");
  return view(row);
}

export async function markDeepnetsFailed(db: AppDb, id: string, error: string) {
  await db.execute(sql`UPDATE deepnets_api_attempts SET state = 'failed', error = ${error.slice(0, 300)}
    WHERE id = ${id}::bigint AND state = 'pending'`);
}
