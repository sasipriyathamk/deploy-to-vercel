import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { syncConf80 } from "@/lib/conf80/book";
import { syncSignals } from "@/lib/signals/engine";
import { listSignals, positionsSummary } from "@/lib/signals/read";
import * as schema from "@/lib/db/schema";

describe("signals engine", () => {
  it("buys a fresh lock, takes partial, exits, re-enters, never double-logs", async () => {
    const db = drizzle(new PGlite(), { schema });
    await applyMigrations(db);
    await syncSignals(db); // stamps start before the lock
    const g = (extra = {}) => JSON.stringify({ at: Date.now(), bundlerRate: 0.05, insiderRate: 0, devHoldRate: 0, top10Rate: 0.2, rugRatio: 0.1, buys1h: 30, ...extra });
    const set = async (mcap: number, conf: number, extra = {}) =>
      db.execute(sql`UPDATE tokens SET last_mcap_usd = ${mcap}, last_price_usd = ${mcap / 1e9}, confidence = ${conf}, gmgn = ${g(extra)}::jsonb WHERE mint = 'M1pump'`);
    await db.execute(sql`INSERT INTO tokens (mint, symbol) VALUES ('M1pump', 'TST') ON CONFLICT DO NOTHING`);
    await set(20_000, 82);
    await syncConf80(db);
    let t = await syncSignals(db);
    expect(t.buys).toBe(1);
    expect((await syncSignals(db)).buys).toBe(0);
    await set(31_000, 83); // +55% early band → partial
    t = await syncSignals(db);
    expect(t.partials).toBe(1);
    await set(19_000, 70); // conf < 72 → exit
    t = await syncSignals(db);
    expect(t.exits).toBe(1);
    await db.execute(sql`UPDATE keel_positions SET exit_at = now() - interval '20 minutes'`);
    await set(16_000, 75);
    await syncSignals(db);
    await set(21_000, 81); // bounced 31% off post-exit low, conf back
    t = await syncSignals(db);
    expect(t.reentries).toBe(1);
    const list = await listSignals(db, {});
    expect(list.signals.map((s) => s.type)).toEqual(["REENTRY", "EXIT", "TAKE_PARTIAL", "BUY"]);
    expect((await listSignals(db, { since: String(list.signals[1]!.id) })).count).toBe(1);
    const p = await positionsSummary(db);
    // partial: 5 * 0.55 = 2.75; exit: 5 * -0.05 = -0.25 → +2.50 realized, win 1/1
    expect(p.summary.realizedUsd).toBeCloseTo(2.5, 6);
    expect(p.summary.winRatePct).toBe(100);
    expect(p.open).toHaveLength(1);
  });
});
