import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { parseConfidenceSearch, searchConfidence } from "@/lib/tokens/confidence-search";

describe("database confidence explorer", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const find = (params: Parameters<typeof parseConfidenceSearch>[0]) => searchConfidence(db, parseConfidenceSearch(params));

  beforeAll(async () => {
    await applyMigrations(db);
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, confidence, last_mcap_usd)
      VALUES ('has-history', 'Historical', 'archived', 94, 250000),
        ('no-history', 'Fallback', 'watching', 76, 58000),
        ('no-confidence', 'Unknown', 'candidate', NULL, 1300000),
        ('below-50', 'Low', 'archived', 49, 7000)`);
    await db.execute(sql`INSERT INTO token_score_history (mint, source, observed_at, confidence, mcap_usd)
      VALUES ('has-history', 'fixture', '2026-12-02T00:00:00Z', 75, 55000),
        ('has-history', 'fixture', '2026-12-02T00:10:00Z', 80, 65000),
        ('has-history', 'fixture', '2026-12-02T00:20:00Z', 88, 125000),
        ('below-50', 'fixture', '2026-12-02T01:00:00Z', 49, 7000)`);
  }, 30_000);

  afterAll(() => client.close());

  it("returns one mint per matching pair, including historical entries for archived tokens", async () => {
    const matches = await find({ confidence: ["75-80", "80-85"], cap: "50-100k" });
    expect(matches.total).toBe(2);
    expect(matches.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ mint: "has-history", confidence: 80, mcap: 65000, latestConfidence: 94, source: "Score history" }),
      expect.objectContaining({ mint: "no-history", confidence: 76, mcap: 58000, source: "Latest available" }),
    ]));
  });

  it("does not combine values from different observations or fall back when history misses", async () => {
    expect((await find({ confidence: "75-80", cap: "100-500k" })).total).toBe(0);
    expect((await find({ minConfidence: "94", maxConfidence: "94", q: "Historical" })).total).toBe(0);
  });

  it("combines presets as unions and applies strict below and inclusive custom limits", async () => {
    expect((await find({ confidence: ["lt50", "85-90"] })).rows.map((row) => row.confidence)).toEqual([49, 88]);
    expect((await find({ confidence: "lt80", minConfidence: "80" })).total).toBe(0);
    expect((await find({ minConfidence: "80", maxConfidence: "80", minCap: "65000", maxCap: "65000" })).total).toBe(1);
  });

  it("filters and sorts observed gains from the same entry while excluding pre-entry peaks", async () => {
    await db.execute(sql`UPDATE tokens SET last_checked_at = '2026-12-02T01:00:00Z',
      last_mcap_usd = 75000, ath_at = '2026-12-01T23:00:00Z', ath_mcap_usd = 900000,
      image_url = 'https://example.test/token.webp'
      WHERE mint = 'has-history'`);
    const peakFiltered = await find({ confidence: "75-80", minPeakGain: "100", minGain: "30", minDrawdown: "35", sort: "peakGain" });
    expect(peakFiltered.rows).toEqual([expect.objectContaining({
      mint: "has-history", confidence: 75, mcap: 55000, peakMcap: 125000, drawdown: 40,
      imageUrl: "https://example.test/token.webp",
    })]);
    expect(peakFiltered.rows[0]?.gain).toBeCloseTo((75000 / 55000 - 1) * 100);
    expect(await find({ confidence: "75-80", minPeakGain: "200" })).toEqual({ total: 0, rows: [] });
    const normal = await find({ confidence: "75-80", q: "Historical" });
    expect(normal.rows[0]?.peakMcap).toBe(125000);
    expect(normal.rows[0]?.mcap).toBe(65000);
    expect((await find({ cap: "50-100k", minLatestCap: "70000" })).rows.map((r) => r.mint)).toEqual(["has-history"]);
  });

  it("matches a recorded milestone even when the token has no score history", async () => {
    const event = { at: "2026-12-02T02:00:00Z", confidence: 91, mcapUsd: 70000, kind: "new_peak" };
    await db.execute(sql`INSERT INTO token_lifecycle (mint, memory) VALUES ('no-confidence', ${JSON.stringify({ milestones: [event] })}::jsonb)`);
    const result = await find({ confidence: "90-95", cap: "50-100k" });
    expect(result.rows).toEqual([expect.objectContaining({
      mint: "no-confidence", confidence: 91, mcap: 70000, source: "Lifecycle milestone",
    })]);
  });

  it("counts all database tokens in the unfiltered view and preserves totals past the page end", async () => {
    expect((await find({})).total).toBe(4);
    expect(await find({ page: "2" })).toEqual({ total: 4, rows: [] });
  });
});
