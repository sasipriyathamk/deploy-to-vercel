import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { loadProStats, parseProStatsQuery } from "@/lib/pro-alerts/stats";
import { sweepProAlerts } from "@/lib/pro-alerts/sweep";

const client = new PGlite();
const db = drizzle(client, { schema });
const at = (minute: number) => new Date(Date.UTC(2025, 1, 1, 20, minute));
const stats = (query = "") => loadProStats(db, parseProStatsQuery(new URLSearchParams(query)));

beforeAll(async () => {
  await applyMigrations(db);
  await db.execute(sql`INSERT INTO tokens (mint, confidence, last_mcap_usd, last_checked_at, first_seen_at) VALUES
    ('target-first', 93, 10000, ${at(0)}, ${at(-30)}),
    ('stop-first', 96, 20000, ${at(0)}, ${at(-120)}),
    ('same-time', 92, 15000, ${at(0)}, ${at(-45)}),
    ('waiting', 91, 25000, ${at(0)}, NULL),
    ('no-cap', 97, NULL, ${at(0)}, NULL)`);
  await db.execute(sql`INSERT INTO token_score_history (mint, observed_at, mcap_usd, source) VALUES
    ('target-first', ${at(-5)}, 100000, 'quotes'),
    ('target-first', ${at(1)}, 20500, 'quotes'),
    ('target-first', ${at(2)}, 900, 'quotes'),
    ('target-first', ${at(3)}, 30000, 'quotes'),
    ('stop-first', ${at(1)}, 2000, 'quotes'),
    ('stop-first', ${at(2)}, 50000, 'quotes'),
    ('same-time', ${at(1)}, 1500, 'quotes'),
    ('same-time', ${at(1)}, 30000, 'quotes'),
    ('waiting', ${at(1)}, 27500, 'quotes')`);
  await sweepProAlerts(db);
});
afterAll(async () => { await client.close(); });

describe("PRO paper-trading stats", () => {
  it("uses the first observed boundary and excludes open, unresolved and unpriced signals from win rate", async () => {
    const result = await stats();
    expect(result.summary).toMatchObject({
      alerts: 5, closed: 2, wins: 1, losses: 1, win_rate: 50, open: 1, unpriced: 1, ambiguous: 1, pending: 0, hit_2x: 3,
    });
    expect(result.summary.average_return_pct).toBeCloseTo(7.5);
    expect(result.summary.profit_factor).toBeCloseTo(105 / 90);
    expect(result.trades).toEqual(expect.arrayContaining([
      expect.objectContaining({ mint: "stop-first", outcome: "loss", exit_mcap: 2000, peak_multiple: 2.5 }),
      expect.objectContaining({ mint: "target-first", outcome: "win", exit_mcap: 20500, peak_multiple: 3 }),
    ]));
  });

  it("uses IST days, combines ranges, orders cohorts by win rate and paginates trades", async () => {
    const result = await stats("from=2025-02-02&to=2025-02-02&minConfidence=92&minMarketCap=10000&maxAgeHours=3&group=confidence&groupSort=winRate&sort=return&limit=1");
    expect(result.summary).toMatchObject({ alerts: 3, closed: 2, win_rate: 50 });
    expect(result.trades).toMatchObject([{ mint: "target-first" }]);
    expect(result.nextOffset).toBe(1);
    expect(result.groups).toMatchObject([{ bucket: "93", win_rate: 100 }, { bucket: "96", win_rate: 0 }, { bucket: "92", win_rate: null }]);
    expect((await stats("to=2025-02-01")).summary).toMatchObject({ alerts: 0, win_rate: null });
    expect((await stats("outcome=loss&group=marketCap")).summary.profit_factor).toBe(0);
    expect(() => parseProStatsQuery(new URLSearchParams("from=2025-02-30"))).toThrow();
  });

  it("retains first exits and excludes pending backfill even if the old market rows expire", async () => {
    await db.execute(sql`DELETE FROM token_score_history WHERE mint IN ('target-first', 'stop-first')`);
    await sweepProAlerts(db);
    expect((await stats()).summary).toMatchObject({ wins: 1, losses: 1, win_rate: 50 });
    await db.execute(sql`UPDATE pro_suggested_alerts SET outcomes_checked_at = NULL WHERE mint = 'target-first'`);
    expect((await stats()).summary).toMatchObject({ wins: 0, losses: 1, pending: 1, win_rate: 0 });
  });
});
