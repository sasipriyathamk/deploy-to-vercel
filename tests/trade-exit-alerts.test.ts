import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { detectExitAlerts, loadExitFeed, loadTradeCard, pushExitAlerts, runLockExitAlerts, verdictFromRow } from "@/lib/trade/exit-alerts";

const NOW = new Date("2026-12-05T08:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
afterEach(() => { delete process.env.NTFY_TOPIC; });

async function mk() {
  const db = drizzle(new PGlite(), { schema });
  await applyMigrations(db);
  return db;
}
/** A lock + token. created = token age (minutes) at the lock. */
async function lock(db: Awaited<ReturnType<typeof mk>>, o: { mint: string; lockedMinAgo: number; entry?: number; mom?: number | null; cur?: number; peak?: number; ageAtLockMin?: number; priceMinAgo?: number }) {
  const entry = o.entry ?? 30_000;
  const created = new Date(NOW.getTime() - (o.lockedMinAgo + (o.ageAtLockMin ?? 120)) * 60_000).toISOString();
  await db.execute(sql`INSERT INTO tokens (mint, symbol, name, confidence, last_mcap_usd, pair_created_at, price_at, last_checked_at)
    VALUES (${o.mint}, ${o.mint.slice(0, 3)}, 'n', 90, ${o.cur ?? entry}, ${created}::timestamptz, ${ago(o.priceMinAgo ?? 2)}::timestamptz, ${ago(o.priceMinAgo ?? 2)}::timestamptz)`);
  await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_momentum, cur_mcap_usd, peak_mcap_usd)
    VALUES (${o.mint}, ${o.mint.slice(0, 3)}, ${ago(o.lockedMinAgo)}::timestamptz, 90, ${entry}, ${o.mom === undefined ? 70 : o.mom}, ${o.cur ?? entry}, ${o.peak ?? o.cur ?? entry})`);
}
const rows = async (db: Awaited<ReturnType<typeof mk>>, mint: string) =>
  ((await db.execute(sql`SELECT kind, mode, push_status FROM lock_exit_alerts WHERE mint = ${mint} ORDER BY kind`)) as unknown as { rows: { kind: string; mode: string; push_status: string }[] }).rows;

describe("exit alert detection", () => {
  it("a new Tradeable lock that hits 1.5x stores one live row, and a second run is a no-op (dedupe)", async () => {
    const db = await mk();
    await lock(db, { mint: "A1", lockedMinAgo: 10, cur: 46_000, peak: 47_000 });
    expect(await detectExitAlerts(db, NOW)).toMatchObject({ watched: 1, inserted: 1, catchup: 0 });
    expect(await detectExitAlerts(db, NOW)).toMatchObject({ inserted: 0 });
    expect(await rows(db, "A1")).toEqual([{ kind: "take_half", mode: "live", push_status: "pending" }]);
  });

  it("1.5x and the stop in the same interval: take half, stop and trail are all stored once", async () => {
    const db = await mk();
    await lock(db, { mint: "B1", lockedMinAgo: 12, cur: 17_000, peak: 46_000 });
    await detectExitAlerts(db, NOW);
    await detectExitAlerts(db, NOW);
    expect((await rows(db, "B1")).map((r) => r.kind)).toEqual(["stop", "take_half", "trail"]);
  });

  it("an already-dead existing lock (first seen long after the lock) is recorded as catch-up and never pushed", async () => {
    process.env.NTFY_TOPIC = "t";
    const db = await mk();
    await lock(db, { mint: "C1", lockedMinAgo: 150, cur: 4_000, peak: 33_000 });
    expect(await detectExitAlerts(db, NOW)).toMatchObject({ inserted: 2, catchup: 2 });
    const r = await rows(db, "C1");
    expect(r.every((x) => x.mode === "catchup" && x.push_status === "none")).toBe(true);
    const posts: unknown[] = [];
    const fetcher = (async (_u: unknown, i?: RequestInit) => { posts.push(JSON.parse(String(i?.body))); return new Response("ok"); }) as typeof fetch;
    expect(await pushExitAlerts(db, { now: NOW, fetcher })).toEqual({ sent: 0, failed: 0 });
    expect(posts).toHaveLength(0);
  });

  it("existing locks are backfilled once: after the first look, a later 3h marker is live", async () => {
    const db = await mk();
    await lock(db, { mint: "D1", lockedMinAgo: 100, cur: 31_000 });
    expect(await detectExitAlerts(db, NOW)).toMatchObject({ inserted: 0 });
    const later = new Date(NOW.getTime() + 85 * 60_000);
    expect(await detectExitAlerts(db, later)).toMatchObject({ inserted: 1, catchup: 0 });
    expect(await rows(db, "D1")).toEqual([{ kind: "time_3h", mode: "live", push_status: "pending" }]);
  });

  it("the 3h marker after a stop is stored but not pushed", async () => {
    const db = await mk();
    await lock(db, { mint: "E1", lockedMinAgo: 190, cur: 10_000, peak: 30_000 });
    await db.execute(sql`UPDATE conf80_locks SET trade_watch_at = ${ago(100)}::timestamptz WHERE mint = 'E1'`);
    await detectExitAlerts(db, NOW);
    const r = await rows(db, "E1");
    expect(r.find((x) => x.kind === "time_3h")?.push_status).toBe("none");
    expect(r.find((x) => x.kind === "stop")?.push_status).toBe("pending");
  });

  it("does not watch non-Tradeable locks: momentum 59, $50k entry, a young token, and locks older than 6h", async () => {
    const db = await mk();
    await lock(db, { mint: "F1", lockedMinAgo: 10, cur: 10_000, mom: 59 });
    await lock(db, { mint: "F2", lockedMinAgo: 10, cur: 10_000, entry: 50_000 });
    await lock(db, { mint: "F3", lockedMinAgo: 10, cur: 10_000, ageAtLockMin: 3 * 24 * 60 });
    await lock(db, { mint: "F4", lockedMinAgo: 400, cur: 10_000 });
    await lock(db, { mint: "F5", lockedMinAgo: 10, cur: 10_000, mom: null });
    expect(await detectExitAlerts(db, NOW)).toMatchObject({ watched: 0, inserted: 0 });
  });

  it("a stale price blocks stop and trail but not 1.5x", async () => {
    const db = await mk();
    await lock(db, { mint: "G1", lockedMinAgo: 20, cur: 10_000, peak: 50_000, priceMinAgo: 90 });
    await detectExitAlerts(db, NOW);
    expect((await rows(db, "G1")).map((r) => r.kind)).toEqual(["take_half"]);
  });

  it("a re-lock (new locked_at) is a new lock and can alert again", async () => {
    const db = await mk();
    await lock(db, { mint: "H1", lockedMinAgo: 20, cur: 46_000 });
    await detectExitAlerts(db, NOW);
    await db.execute(sql`UPDATE conf80_locks SET locked_at = ${ago(5)}::timestamptz, trade_watch_at = NULL WHERE mint = 'H1'`);
    await detectExitAlerts(db, NOW);
    expect((await rows(db, "H1"))).toHaveLength(2);
  });
});

describe("exit alert push", () => {
  it("pushes one grouped message per lock, marks sent, and never re-sends; a failure is retried up to 3 times", async () => {
    process.env.NTFY_TOPIC = "t";
    const db = await mk();
    await lock(db, { mint: "P1", lockedMinAgo: 12, cur: 17_000, peak: 46_000 });
    await detectExitAlerts(db, NOW);
    const posts: { title: string; message: string }[] = [];
    let status = 500;
    const fetcher = (async (_u: unknown, i?: RequestInit) => { posts.push(JSON.parse(String(i?.body))); return new Response("x", { status }); }) as typeof fetch;
    expect(await pushExitAlerts(db, { now: NOW, fetcher })).toEqual({ sent: 0, failed: 1 });
    status = 200;
    expect(await pushExitAlerts(db, { now: NOW, fetcher })).toEqual({ sent: 1, failed: 0 });
    expect(await pushExitAlerts(db, { now: NOW, fetcher })).toEqual({ sent: 0, failed: 0 });
    expect(posts).toHaveLength(2);
    expect(posts[1]!.title).toContain("take half + stop + trail exit");
    expect((await rows(db, "P1")).every((r) => r.push_status === "sent")).toBe(true);
  });

  it("does nothing without NTFY_TOPIC, and the app feed + token card still show the alerts", async () => {
    const db = await mk();
    await lock(db, { mint: "Q1", lockedMinAgo: 12, cur: 46_000 });
    const res = await runLockExitAlerts(db, { now: NOW });
    expect(res).toMatchObject({ inserted: 1, sent: 0 });
    const feed = await loadExitFeed(db, 10);
    expect(feed[0]).toMatchObject({ mint: "Q1", kind: "take_half", mode: "live" });
    const card = await loadTradeCard(db, "Q1");
    expect(card?.verdict.tag).toBe("tradeable");
    expect(card?.alerts).toHaveLength(1);
  });

  it("verdictFromRow uses token age at the lock, not now", () => {
    const base = { entry_mcap_usd: 30_000, entry_momentum: 70, locked_at: "2026-12-05T06:00:00Z", gmgn_created: null };
    expect(verdictFromRow({ ...base, pair_created_at: "2026-12-05T01:00:00Z" }).tag).toBe("tradeable");
    expect(verdictFromRow({ ...base, pair_created_at: "2026-12-01T01:00:00Z" }).tag).toBe("none");
    expect(verdictFromRow({ ...base, pair_created_at: "2026-02-01T01:00:00Z" }).tag).toBe("skip");
    expect(verdictFromRow({ ...base, pair_created_at: null }).tag).toBe("none");
  });
});
