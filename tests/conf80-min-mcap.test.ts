import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { runConf80Step, syncConf80 } from "@/lib/conf80/book";
import { updateToken, gainRefreshMints, conf80ReadyMints } from "@/lib/db/repo";
import { buildLockDecision } from "@/lib/capture/decision";
import { lockSentence } from "@/lib/capture/explain";

describe("Conf80 $11K minimum = waiting state, never a block", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const A = "Ready1111111111111111111111111111111111111111";
  const B = "Unkno111111111111111111111111111111111111111";
  const C = "Big11111111111111111111111111111111111111111";
  beforeAll(async () => {
    await applyMigrations(db);
    for (const [mint, mcap, checkedAgoMin] of [[A, 9_500, 1], [B, 9_000, 120], [C, 40_000, 1]] as const) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, pair_created_at, top10_pct)
        VALUES (${mint}, ${mint.slice(0, 5)}, 'watching', 90, 85, ${mcap}, 0.00001, now() - (${checkedAgoMin} * interval '1 minute'), now() - interval '5 hours', 20)`);
    }
  }, 30_000);
  afterAll(async () => { await client.close(); });

  const lock = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_locks WHERE mint = ${mint}`))[0];
  const ready = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_ready WHERE mint = ${mint}`))[0];

  it("locks >= $11K immediately, parks < $11K and unknown/stale MC as ready", async () => {
    expect(await runConf80Step(db,Date.now()-1)).toMatchObject({locked:0,note:"partial; lock sync deferred"});
    const out = await runConf80Step(db,Date.now()+15_000);
    expect(out.locked).toBe(1);
    expect(await lock(C)).toBeTruthy();
    expect((await lock(C))!.ready_at).toBeNull();
    expect(await lock(A)).toBeUndefined();
    expect((await ready(A))!.reason).toBe("below_min");
    expect((await ready(B))!.reason).toBe("mcap_unknown");
    expect(await conf80ReadyMints(db)).toEqual(expect.arrayContaining([A, B]));
    expect((await gainRefreshMints(db, 10)).slice(0, 2).sort()).toEqual([A, B].sort());
  });

  it("never archives a waiting token (no age-out), and keeps ready_at across ticks", async () => {
    const first = (await ready(A))!.ready_at;
    await updateToken(db, A, { status: "archived", archiveReason: "stale_1h", archivedAt: new Date() });
    const t = asRows<{ status: string }>(await db.execute(sql`SELECT status FROM tokens WHERE mint = ${A}`))[0]!;
    expect(t.status).toBe("watching");
    await syncConf80(db);
    expect(String((await ready(A))!.ready_at)).toBe(String(first));
  });

  it("other check failing while waiting only flips passing; ready_at survives; locks on crossing with both times", async () => {
    await db.execute(sql`UPDATE tokens SET confidence = 70 WHERE mint = ${A}`);
    await syncConf80(db);
    expect((await ready(A))!.passing).toBe(false);
    await db.execute(sql`UPDATE tokens SET confidence = 86, last_mcap_usd = 11_200, last_checked_at = now() WHERE mint = ${A}`);
    const out = await syncConf80(db);
    expect(out.locked).toBe(1);
    const l = (await lock(A))!;
    expect(Number(l.entry_mcap_usd)).toBe(11_200);
    expect(l.ready_at).toBeTruthy();
    expect(l.mcap_crossed_at).toBeTruthy();
    expect(l.mcap_source).toBe("token");
    expect((await ready(A))!.locked_at).toBeTruthy();
    const d = buildLockDecision({ confidence: 86, mcap_usd: 11_200, top10_pct: 20 }, new Date().toISOString(), { ...l, ready_mcap_usd: 9_500 });
    const c = d.checks.find((x) => x.key === "min_mcap")!;
    expect(c.pass).toBe(true);
    expect(c.note).toMatch(/waited/);
    expect(d.summary).toContain("5/5 vetoes clear");
    expect(lockSentence(d)).toMatch(/waited \(not blocked\)/);
  });

  it("stale MC with a fresh capture snapshot uses the snapshot MC", async () => {
    await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, status, completed_at, fields)
      VALUES (${B}, 'manual', 'done', now(), ${JSON.stringify({ mcap_usd: { v: 12_500, s: "dex", st: "landed" } })}::jsonb)`);
    const out = await syncConf80(db);
    expect(out.locked).toBe(1);
    const l = (await lock(B))!;
    expect(Number(l.entry_mcap_usd)).toBe(12_500);
    expect(l.mcap_source).toBe("capture_snapshot");
  });

  it("old locks without mcap_source get no min-MC check (pre-rule)", () => {
    const d = buildLockDecision({ confidence: 86, mcap_usd: 8_700 }, null, { mcap_source: null });
    expect(d.checks.some((x) => x.key === "min_mcap")).toBe(false);
  });
});
