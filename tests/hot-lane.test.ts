import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { enqueueRankMoveRechecks, excludeMajors, gainRefreshMints, hotLaneMints, updateToken } from "@/lib/db/repo";
import * as schema from "@/lib/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema }) as unknown as Parameters<typeof hotLaneMints>[0];
const ago = (min: number) => new Date(Date.now() - min * 60_000);

beforeAll(async () => {
  await applyMigrations(db);
  const rows: [string, string, number | null, number | null, Date | null, string | null][] = [
    ["hotLocked", "watching", 70, 40000, ago(10), "Runner"],
    ["hotConf", "watching", 80, 20000, ago(8), "Meme"],
    ["freshConf", "watching", 82, 20000, ago(1), "Meme2"],
    ["lowConf", "watching", 60, 20000, ago(9), "Meh"],
    ["dust", "watching", 50, 3000, ago(20), "Dust"],
    ["dustOld", "watching", 50, 3000, ago(90), "DustOld"],
    ["dustLocked", "watching", 50, 3000, ago(20), "DustLocked"],
    ["mid", "watching", 50, 30000, ago(20), "Mid"],
    ["XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", "watching", 50, 9e9, ago(20), "Apple xStock"],
    ["3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", "watching", 50, 9e9, ago(20), "Wrapped BTC (Wormhole)"],
    ["Abc111111111111111111111111111111111111pump", "watching", 50, 30000, ago(20), "Apple xStock"],
  ];
  for (const [mint, status, conf, mc, checked, name] of rows) {
    await db.execute(sql`INSERT INTO tokens (mint, status, confidence, last_mcap_usd, last_checked_at, name) VALUES (${mint}, ${status}, ${conf}, ${mc}, ${checked}, ${name})`);
  }
  await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd) VALUES ('hotLocked', ${ago(60)}, 82, 15000), ('dustLocked', ${ago(60)}, 82, 15000)`);
});
afterAll(async () => { await client.close(); });

describe("hot / slow lanes", () => {
  it("hot lane: locked first, conf>=78 at $8K+, skips fresh and low-conf", async () => {
    expect(await hotLaneMints(db)).toEqual(["hotLocked", "hotConf"]);
  });
  it("slow lane: dust waits an hour unless locked in 24h", async () => {
    const m = await gainRefreshMints(db, 100);
    expect(m).toContain("dustOld");
    expect(m).toContain("dustLocked");
    expect(m).toContain("mid");
    expect(m).not.toContain("dust");
  });
  it("majors sweep stops tracking without deleting", async () => {
    expect(await excludeMajors(db)).toBe(2);
    expect(await excludeMajors(db)).toBe(0);
    const r = (await db.execute(sql`SELECT count(*)::int AS n FROM tokens WHERE archive_reason = 'major' AND status = 'rejected_junk'`)) as unknown as { rows: { n: number }[] };
    expect(r.rows[0]!.n).toBe(2);
    const pump = (await db.execute(sql`SELECT status FROM tokens WHERE mint = 'Abc111111111111111111111111111111111111pump'`)) as unknown as { rows: { status: string }[] };
    expect(pump.rows[0]!.status).toBe("watching");
  });
  it("rank trigger enqueues a deduped recheck on a 30% move", async () => {
    const q = await enqueueRankMoveRechecks(db, [{ mint: "hotConf", mcap: 30000 }, { mint: "lowConf", mcap: 60000 }, { mint: "mid", mcap: 31000 }]);
    expect(q).toEqual(["hotConf"]);
    expect(await enqueueRankMoveRechecks(db, [{ mint: "hotConf", mcap: 30000 }])).toEqual([]);
  });
  it("85/90 crossing writes a refresh score-history row", async () => {
    await updateToken(db, "mid", { confidence: 86, lastCheckedAt: new Date() });
    await updateToken(db, "mid", { confidence: 88, lastCheckedAt: new Date() });
    await updateToken(db, "mid", { confidence: 91, lastCheckedAt: new Date() });
    const r = (await db.execute(sql`SELECT confidence, metrics->>'crossed' AS crossed FROM token_score_history WHERE mint = 'mid' AND source = 'refresh' ORDER BY id`)) as unknown as { rows: { confidence: number; crossed: string }[] };
    expect(r.rows.map((x) => [Number(x.confidence), x.crossed])).toEqual([[86, "85"], [91, "90"]]);
  });
});
