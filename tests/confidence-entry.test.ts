import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { persistMarketCheck, updateToken } from "@/lib/db/repo";
import { readLive } from "@/lib/live/read";
import { conf80Summary } from "@/lib/conf80/book";
import { confidenceEntries } from "@/lib/tokens/confidence-entry";

it("freezes the first published reading above 85, including when confidence later falls", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status) VALUES ('snapshot-mint', 'Test', 'watching')`);
    const mint = "snapshot-mint";
    await updateToken(db, mint, { confidence: 85, lastMcapUsd: 20_000 });
    expect((await confidenceEntries(db, [mint])).size).toBe(0);
    const checkedAt = new Date("2026-12-03T04:43:00Z");
    await persistMarketCheck(db, mint, { confidence: 93, lastMcapUsd: 79_400, lastPriceUsd: 0.00008 },
      { mint, stage: "recheck", passed: true, flags: [], payload: {}, checkedAt });
    await updateToken(db, mint, { confidence: 30, lastMcapUsd: 18_000 });
    await updateToken(db, mint, { confidence: 97, lastMcapUsd: 120_000 });
    expect((await confidenceEntries(db, [mint])).get(mint)).toMatchObject({
      confidence: 93, mcapUsd: 79_400, priceUsd: 0.00008, at: checkedAt.toISOString(), source: "published",
    });
    await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd, entry_price_usd, peak_mcap_usd)
      VALUES (${mint}, ${checkedAt}, 93, 79_400, 0.00008, 146_430)`);
    const [live] = await readLive(db, "token", mint);
    const summary = await conf80Summary(db, mint);
    expect(live.lk?.g).toBeCloseTo((120_000 / 79_400 - 1) * 100);
    expect(summary.rows[0]?.gainPct).toBe(live.lk?.g);
    expect(summary.rows[0]?.peakGainPct).toBe(live.lk?.pg);
  } finally {
    await client.close();
  }
}, 30_000);
