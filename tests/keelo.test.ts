import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { KEELO, classify, exitStep, stopPrice, type PositionState } from "@/lib/keelo/rules";
import { keeloCash, runKeelo, tryKeeloLease, releaseKeeloLease } from "@/lib/keelo/run";

const T0 = Date.parse("2026-11-29T16:00:00Z");
const pos = (o: Partial<PositionState> = {}): PositionState => ({
  entryPrice: 1, entryMcap: 50_000, targetX: 5, qtyInitial: 100, qtyOpen: 100, peakPrice: 1, tp1Done: false, tp2Done: false, openedAtMs: T0, missingSinceMs: null, ...o,
});
const mk = (price: number | null, at = T0, liq: number | null = 20_000) => ({ price, mcap: price == null ? null : price * 50_000, liq, at });

describe("Keelo exits (pure)", () => {
  it("hard stop at -35% before TP1", () => {
    expect(exitStep(pos(), mk(0.66), T0, 20_000).sells).toEqual([]);
    const r = exitStep(pos(), mk(0.64), T0, 20_000);
    expect(r.sells.map((s) => [s.kind, s.qty])).toEqual([["stop", 100]]);
  });
  it("+55% sells 40%, then 2.5x sells 25% (under-$100K band), stop moves to breakeven+", () => {
    const r = exitStep(pos(), mk(1.6), T0, 20_000);
    expect(r.sells.map((s) => [s.kind, s.qty])).toEqual([["tp1", 40]]);
    expect(stopPrice({ entryPrice: 1, peakPrice: 1.6, tp1Done: true })).toBeCloseTo(1.12);
    const r2 = exitStep(pos({ tp1Done: true, qtyOpen: 60, peakPrice: 1.6 }), mk(2.6), T0, 20_000);
    expect(r2.sells.map((s) => [s.kind, s.qty])).toEqual([["tp2", 25]]);
  });
  it("$100K+ entry: tp2 at 2x and full exit at 3x; under $100K full exit at 5x", () => {
    expect(exitStep(pos({ targetX: 3, tp1Done: true, qtyOpen: 60, peakPrice: 1.6 }), mk(2.05), T0, 20_000).sells[0]!.kind).toBe("tp2");
    expect(exitStep(pos({ targetX: 3, tp1Done: true, tp2Done: true, qtyOpen: 35, peakPrice: 2.5 }), mk(3.1), T0, 20_000).sells.map((s) => [s.kind, s.qty])).toEqual([["target", 35]]);
    expect(exitStep(pos({ tp1Done: true, tp2Done: true, qtyOpen: 35, peakPrice: 4 }), mk(5.2), T0, 20_000).sells[0]!.kind).toBe("target");
  });
  it("WOLF21 round trip: peak 4.39x then falling sells the rest by the 35% trail (about 2.85x)", () => {
    const p = pos({ tp1Done: true, tp2Done: true, qtyOpen: 35, peakPrice: 4.39 });
    expect(exitStep(p, mk(3.0), T0, 20_000).sells).toEqual([]);
    expect(exitStep(p, mk(2.8), T0, 20_000).sells.map((s) => s.kind)).toEqual(["trail"]);
  });
  it("stale price: no action; vanished 45 min: written off; dead liquidity: written off", () => {
    expect(exitStep(pos(), mk(0.1, T0 - 10 * 60_000), T0, 20_000).sells).toEqual([]);
    expect(exitStep(pos({ missingSinceMs: T0 - 44 * 60_000 }), mk(null), T0, null).sells).toEqual([]);
    expect(exitStep(pos({ missingSinceMs: T0 - 46 * 60_000 }), mk(null), T0, null).sells[0]).toMatchObject({ kind: "rug", price: 0 });
    expect(exitStep(pos(), mk(1.2), T0, 400).sells[0]!.kind).toBe("rug");
  });
  it("grades: A best sleeve, hot is small, old+weak skipped, >$600K skipped", () => {
    const base = { mint: "m", entryAtMs: T0, entryMcap: 50_000, momentum: 90, flow: 40, safety: 75, chg1h: 50, ageH: 2, honeypot: false };
    expect(classify(base)).toMatchObject({ tier: "A", size: 75 });
    expect(classify({ ...base, chg1h: 2000, ageH: 0.3 })).toMatchObject({ tier: "A", size: 30 });
    expect(classify({ ...base, momentum: 30, ageH: 48 }).tier).toBeNull();
    expect(classify({ ...base, entryMcap: 700_000 }).tier).toBeNull();
  });
});

describe("Keelo run (pglite): no double buy, cash from fills", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  beforeAll(async () => { await applyMigrations(db); });
  afterAll(async () => { await client.close(); });

  it("lease blocks overlap; one position per mint even across runs; cash = bankroll - buys", async () => {
    const now = Date.now();
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, pair_created_at) VALUES ('MINTA', 'AAA', 'candidate', ${new Date(now - 2 * 3_600_000)}) ON CONFLICT DO NOTHING`);
    await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_mcap_usd, entry_source, snapshot) VALUES ('MINTA', ${new Date(now - 5 * 60_000)}, 50000, 'lock', ${JSON.stringify({ conf: 85, momentum: 90, flow: 40, safety: 75, chg1h: 50 })}::jsonb)`);
    const prices = async () => new Map([["MINTA", { price: 0.00005, mcap: 50_000, liq: 20_000, at: Date.now(), symbol: "AAA" }]]);
    expect(await tryKeeloLease(db, 0)).toBe(true);
    expect((await runKeelo(db, { prices, gapSec: 0 })).skipped).toBeTruthy(); // overlapping run refused
    await releaseKeeloLease(db);
    const a = await runKeelo(db, { prices, gapSec: 0 });
    expect(a.buys).toBe(1);
    const b = await runKeelo(db, { prices, gapSec: 0 });
    expect(b.buys).toBe(0);
    expect((await runKeelo(db, { prices })).skipped).toBeTruthy(); // < 4.5 min since last run
    const n = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM keelo_trades WHERE side = 'buy'`))[0]!.n;
    expect(n).toBe(1);
    expect(await keeloCash(db)).toBeCloseTo(KEELO.bankroll - 75);
  });
});
