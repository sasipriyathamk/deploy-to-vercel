import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import type { AppDb } from "@/lib/db";
import { readChanakya, readChanakyaSnapshots } from "@/lib/db/chanakya";

it("backfills across Keel sources and retains entry, milestones and drawdown after confidence falls", async () => {
  const client = new PGlite();
  try {
    await client.exec(`
      CREATE TABLE tokens (mint text PRIMARY KEY, name text, symbol text, image_url text, confidence int,
        last_checked_at timestamptz, price_at timestamptz, last_price_usd float8, last_mcap_usd float8);
      CREATE TABLE token_score_history (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, mint text, observed_at timestamptz, confidence int, price_usd float8, mcap_usd float8);
      CREATE TABLE conf80_locks (mint text, locked_at timestamptz, entry_confidence int, entry_price_usd float8, entry_mcap_usd float8);
      CREATE TABLE intel_entries (mint text, entry_at timestamptz, snapshot jsonb, entry_price_usd float8, entry_mcap_usd float8);
      CREATE TABLE intel_live (mint text, price_at timestamptz, price_usd float8, mcap_usd float8);
      CREATE TABLE token_checks (id bigint GENERATED ALWAYS AS IDENTITY, mint text, checked_at timestamptz, payload jsonb);
      INSERT INTO tokens VALUES ('both', 'Both', 'BTH', NULL, 85, '2026-12-02 10:00Z', NULL, 2, 200);
      INSERT INTO conf80_locks VALUES ('both', '2026-12-02 10:00Z', 94, 2, 200);
      INSERT INTO token_score_history (mint, observed_at, confidence, price_usd, mcap_usd) VALUES ('both', '2026-12-01 10:00Z', 90, 1, 100);
      INSERT INTO intel_entries VALUES ('intel', '2026-12-01 10:00Z', '{"conf":91}', NULL, 200);
      INSERT INTO token_checks (mint, checked_at, payload) VALUES
        ('both', '2026-11-30 10:00Z', '{"priceUsd":1000,"mcapUsd":100000}'),
        ('both', '2026-12-02 11:00Z', '{"snap":{"priceUsd":51,"mcapUsd":5100}}'),
        ('both', '2026-12-02 12:00Z', '{"priceUsd":3,"mcapUsd":300}');
    `);
    await client.exec(readFileSync("db/migrations/0043_chanakya.sql", "utf8"));
    await client.exec(`
      INSERT INTO intel_live VALUES ('intel', '2026-12-02 16:00Z', NULL, 400);
      INSERT INTO tokens VALUES ('crosses', 'Crosses', NULL, NULL, 89, now(), NULL, 1, 100);
      UPDATE tokens SET confidence = 90 WHERE mint = 'crosses';
      UPDATE tokens SET confidence = 88, price_at = now() + interval '1 second',
        last_price_usd = 4, last_mcap_usd = 400 WHERE mint = 'crosses';
      UPDATE tokens SET confidence = 99 WHERE mint = 'crosses';
      INSERT INTO tokens VALUES ('below', 'Below', NULL, NULL, 89, now(), NULL, 1, 100);
    `);

    const db = drizzle(client) as unknown as AppDb;
    const result = await readChanakya(db, new URLSearchParams());
    expect(result).toMatchObject({
      total: 3, matching: 3, milestones: [3, 2, 1, 1, 1],
      leaders: [
        { mint: "crosses", confidence: 90, entry_mcap: 100, gain: 4 },
        { mint: "both", confidence: 90, entry_price: 1, gain: 3, peak: 51 },
        { mint: "intel", basis: "market cap", gain: 2 },
      ],
    });
    expect(result.leaders[1].drawdown).toBeCloseTo(3 / 51 - 1);
    const filtered = await readChanakya(db, new URLSearchParams("milestone=50&q=BTH"));
    expect(filtered).toMatchObject({ matching: 1, tokens: [{ mint: "both" }] });
    const ranged = await readChanakya(db, new URLSearchParams(
      "gainMin=150&gainMax=250&peakMin=50&drawdownMin=90&marketCapMax=350&entryMax=150&confidenceMax=90",
    ));
    expect(ranged).toMatchObject({ matching: 1, tokens: [{ mint: "both" }] });
    expect(await readChanakya(db, new URLSearchParams(), "both")).toMatchObject({
      total: 1, tokens: [{ mint: "both", entry_price: 1 }],
    });
    expect(await readChanakya(db, new URLSearchParams(), "below")).toMatchObject({
      total: 0, tokens: [],
    });
    const detail = await readChanakyaSnapshots(db, "both", null);
    expect(detail.snapshots).toHaveLength(4);
    expect(detail.snapshots[0]).toMatchObject({ market: { priceUsd: 3 } });
  } finally {
    await client.close();
  }
});
