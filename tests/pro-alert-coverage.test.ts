import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { pruneCapture } from "@/lib/capture/worker";
import { applyMigrations } from "@/lib/db/migrate";
import { updateToken } from "@/lib/db/repo";
import * as schema from "@/lib/db/schema";
import { loadProStats, parseProStatsQuery } from "@/lib/pro-alerts/stats";
import { listProAlerts, loadProAlert } from "@/lib/pro-alerts/store";
import { sweepProAlerts } from "@/lib/pro-alerts/sweep";

const client = new PGlite();
const db = drizzle(client, { schema });
const stats = (search = "") => loadProStats(db, parseProStatsQuery(new URLSearchParams(search)));

beforeAll(async () => { await applyMigrations(db); });
afterAll(async () => { await client.close(); });

it("shows all qualifying mints before batching, including snapshot-only and Keel Intel-only evidence", async () => {
  await db.execute(sql`INSERT INTO tokens (mint, confidence, last_checked_at, status)
    SELECT 'distractor-' || n, 89, '2025-01-01', 'archived' FROM generate_series(1, 450) n`);
  await db.execute(sql`INSERT INTO tokens (mint, name, confidence, last_checked_at, status) VALUES
    ('z-archived', 'Historic capture', 70, '2025-01-04', 'archived'), ('transient', 'New token', 60, '2025-01-04', 'seen')`);
  await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, status, created_at, completed_at, keel_state)
    VALUES ('z-archived', 'trigger', 'complete', '2025-01-01 01:00Z', '2025-01-01 01:05Z', '{"confidence":"90","mcap_usd":18000}'),
      ('z-archive-only', 'discovery', 'complete', '2025-01-01 01:00Z', '2025-01-01 01:05Z', '{"confidence":96,"mcap_usd":28000}'),
      ('invalid', 'lock', 'complete', '2025-01-01 01:00Z', '2025-01-01 01:05Z', '{"confidence":"not scored"}')`);
  await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_mcap_usd, snapshot) VALUES
    ('intel-only', '2025-01-02', 22000, '{"conf":"91"}'), ('z-archived', '2025-01-03', 30000, '{"conf":98}')`);
  await updateToken(db, "transient", { confidence: 90, lastMcapUsd: 17000, lastCheckedAt: new Date("2025-01-05") });
  await updateToken(db, "transient", { confidence: 60, lastCheckedAt: new Date("2025-01-06") });

  await pruneCapture(db);
  await db.execute(sql`UPDATE tokens SET image_url = 'https://example.com/stored.png' WHERE mint = 'z-archived'`);
  await db.execute(sql`INSERT INTO market_cache (cache_key, payload) VALUES
    ('dex:intel-only', '{"imageUrl":"https://example.com/cached.png","name":"Intel metadata","symbol":"INT"}'),
    ('dex:z-archived', '{"imageUrl":"https://example.com/unused.png","name":"Alternate name"}')`);
  const before = await stats();
  expect(before.trades).toEqual(expect.arrayContaining([
    expect.objectContaining({ mint: "intel-only", image_url: "https://example.com/cached.png", name: "Intel metadata", symbol: "INT" }),
    expect.objectContaining({ mint: "z-archived", image_url: "https://example.com/stored.png", name: "Historic capture" }),
    expect.objectContaining({ mint: "z-archive-only", image_url: null }),
  ]));
  expect(before.summary).toMatchObject({ alerts: 4, snapshot_alerts: 2, intel_alerts: 2, indexed_alerts: 0, pending: 4 });
  expect((await stats("coverage=intel")).summary.alerts).toBe(2);
  expect((await stats("coverage=snapshot")).summary.alerts).toBe(2);
  expect((await listProAlerts(db, 10, 0)).alerts).toHaveLength(4);
  expect(await loadProAlert(db, "intel-only")).toMatchObject({ confidence: 91, label: "Intel entry" });
  expect(await loadProAlert(db, "z-archived")).toMatchObject({ confidence: 90, entryMcap: 18000, label: "Trigger" });

  const run = await sweepProAlerts(db, 2);
  expect(run.discovered).toBe(2);
  expect((await stats()).summary).toMatchObject({ alerts: 4, indexed_alerts: 2, pending: 2 });
  await sweepProAlerts(db, 2);
  expect((await stats()).summary).toMatchObject({ alerts: 4, indexed_alerts: 4, pending: 0 });
  await db.execute(sql`DELETE FROM capture_state WHERE k = 'last_prune'`);
  await pruneCapture(db);
  await db.execute(sql`DELETE FROM tokens WHERE mint = 'transient'`);
  expect((await stats("coverage=snapshot")).summary.alerts).toBe(2);
  expect((await stats()).summary.alerts).toBe(4);
  expect(await loadProAlert(db, "transient")).toMatchObject({ confidence: 90, entryMcap: 17000 });
});
