import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { loadPurgeCounts, purgeBatch, purgeCandidates, runPurgeStep } from "@/lib/purge/sub5k";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;
const OLD = "now() - interval '3 hours'";
const count = async (table: string, mint: string) => Number(asRows<{ n: string }>(await db.execute(sql.raw(`SELECT count(*) AS n FROM ${table} WHERE mint = '${mint}'`)))[0]!.n);

async function token(mint: string, o: { mc: number | null; seen?: number; ath?: number; age?: string; lock?: { entry: number; cur: number; peak: number } }) {
  await db.execute(sql.raw(`INSERT INTO tokens (mint, symbol, first_seen_at, first_seen_mcap_usd, last_mcap_usd, ath_mcap_usd, price_at, last_checked_at, status)
    VALUES ('${mint}', 'S${mint}', ${o.age ?? OLD}, ${o.seen ?? 6000}, ${o.mc ?? "NULL"}, ${o.ath ?? o.seen ?? 6000}, now(), now(), 'seen')`));
  await db.execute(sql.raw(`INSERT INTO raw_events (signature, wallet, mint, side) VALUES ('sig-${mint}', 'w1', '${mint}', 'buy')`)).catch(() => undefined);
  await db.execute(sql.raw(`INSERT INTO token_score_history (mint, observed_at, mcap_usd) VALUES ('${mint}', now(), ${o.mc ?? 1})`)).catch(() => undefined);
  if (o.lock) await db.execute(sql.raw(`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, cur_mcap_usd, peak_mcap_usd, last_updated_at)
    VALUES ('${mint}', 'S${mint}', ${OLD}, 85, ${o.lock.entry}, ${o.lock.cur}, ${o.lock.peak}, now())`));
}

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await applyMigrations(db);
  await db.execute(sql`INSERT INTO wallets (address, label) VALUES ('w1', 'w1') ON CONFLICT DO NOTHING`).catch(() => undefined);
  await token("RUG1", { mc: 3000, seen: 8000, ath: 9000 });
  await db.execute(sql`INSERT INTO keelo_positions (mint, symbol, tier, entry_reason, cost_usd, entry_price_usd, target_x, qty_initial, qty_open, peak_price_usd) VALUES ('RUG1', 'SRUG1', 't', 'r', 1, 1, 2, 1, 1, 1)`).catch((e) => { throw e; });
  await db.execute(sql`INSERT INTO keelo_trades (position_id, mint, side, kind, usd, qty, price_usd) SELECT id, mint, 'buy', 'entry', 1, 1, 1 FROM keelo_positions WHERE mint = 'RUG1'`).catch((e) => { throw e; });
  await token("RAN1", { mc: 4000, seen: 6000, ath: 20000 });
  await token("LOCK1", { mc: 4200, seen: 10000, ath: 70000, lock: { entry: 30000, cur: 4200, peak: 70000 } });
  await token("LIVE1", { mc: 9000 });
  await token("NEW1", { mc: 4000, age: "now() - interval '2 minutes'" });
  await token("NULL1", { mc: null });
  await token("EDGE1", { mc: 5000 });
});
afterAll(async () => { await client.close(); });

describe("sub-$5K purge", () => {
  it("does nothing while the switch is off", async () => {
    expect(await runPurgeStep(db, Date.now() + 30_000)).toEqual({ enabled: false, purged: 0 });
    expect(await count("tokens", "RUG1")).toBe(1);
  });
  it("candidates are only confirmed sub-5K tokens past the grace period", async () => {
    expect((await purgeCandidates(db, 50)).sort()).toEqual(["LOCK1", "RAN1", "RUG1"]);
  });
  it("purges with a summary row, deletes dependents, keeps wallets, is idempotent and allows re-entry", async () => {
    const wBefore = Number(asRows<{ n: string }>(await db.execute(sql`SELECT count(*) AS n FROM wallets`))[0]!.n);
    await db.execute(sql`UPDATE token_purge_control SET enabled = true`);
    const r = await runPurgeStep(db, Date.now() + 30_000);
    expect(r).toEqual({ enabled: true, purged: 3 });
    expect(await count("keelo_trades", "RUG1")).toBe(0); expect(await count("keelo_positions", "RUG1")).toBe(0);
    for (const m of ["RUG1", "RAN1", "LOCK1"]) { expect(await count("tokens", m)).toBe(0); expect(await count("raw_events", m)).toBe(0); expect(await count("token_score_history", m)).toBe(0); }
    expect(await count("conf80_locks", "LOCK1")).toBe(0);
    for (const m of ["LIVE1", "NEW1", "NULL1", "EDGE1"]) expect(await count("tokens", m)).toBe(1);
    const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mint, category, was_locked, peak_x, basis, last_mcap FROM token_purges ORDER BY mint`));
    expect(rows.map((x) => [x.mint, x.category, x.was_locked, x.basis])).toEqual([["LOCK1", "ran_then_rugged", true, "lock"], ["RAN1", "ran_then_rugged", false, "seen"], ["RUG1", "rugged", false, "seen"]]);
    expect(Number(rows[0]!.peak_x)).toBeCloseTo(70000 / 30000);
    expect(await loadPurgeCounts(db)).toEqual({ rugged: 1, ranThenRugged: 2 });
    expect(Number(asRows<{ n: string }>(await db.execute(sql`SELECT count(*) AS n FROM wallets`))[0]!.n)).toBe(wBefore);
    // idempotent: second run purges nothing and writes no extra summary rows
    expect(await runPurgeStep(db, Date.now() + 30_000)).toEqual({ enabled: true, purged: 0 });
    await purgeBatch(db, ["RUG1"]); // already gone: a stale batch writes no summary row
    expect((await loadPurgeCounts(db)).rugged).toBe(1);
    // re-entry: the same mint can be inserted again as a fresh token
    await token("RUG1", { mc: 12000 });
    expect(await count("tokens", "RUG1")).toBe(1);
  });
  it("a stray high reading from another source blocks the purge", async () => {
    await token("MIX1", { mc: 3000, lock: { entry: 20000, cur: 8000, peak: 30000 } });
    await db.execute(sql`UPDATE conf80_locks SET last_updated_at = now() WHERE mint = 'MIX1'`);
    expect(await purgeCandidates(db, 50)).not.toContain("MIX1");
  });
});
