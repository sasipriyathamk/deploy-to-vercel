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
  const seedReceipt = async (mint:string) => db.execute(sql`UPDATE tokens SET mcap_at=price_at,market_receipt=jsonb_build_object(
    'v',1,'mint',mint,'baseMint',mint,'pool','fixture-pool','scope','pool','source','dexscreener',
    'observedAt',floor(extract(epoch from price_at)*1000)::bigint,'receivedAt',floor(extract(epoch from price_at)*1000)::bigint,
    'clockKind','provider_received','status','valid','capOrigin','dexscreener.marketCap','fields',jsonb_build_object(
      'price',last_price_usd,'mc',last_mcap_usd,'liq',last_liq_usd,'volH1',last_vol_h1,'changeH1',last_price_change_h1))
    WHERE mint=${mint}`);
  beforeAll(async () => {
    await applyMigrations(db);
    for (const [mint, mcap, checkedAgoMin] of [[A, 9_500, 1], [B, 9_000, 120], [C, 40_000, 1]] as const) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, pair_created_at, top10_pct)
        VALUES (${mint}, ${mint.slice(0, 5)}, 'watching', 90, 85, ${mcap}, 0.00001, now() - (${checkedAgoMin} * interval '1 minute'), now() - interval '5 hours', 20)`);
      await db.execute(sql`UPDATE tokens SET price_at=last_checked_at WHERE mint=${mint}`);await seedReceipt(mint);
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
    await db.execute(sql`UPDATE tokens SET confidence = 86, last_mcap_usd = 11_200, last_checked_at = now(), price_at=now() WHERE mint = ${A}`);
    await seedReceipt(A);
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

  it("stale MC with a completion-only capture stays pending; coherent fresh receipt crosses", async () => {
    await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, status, completed_at, fields)
      VALUES (${B}, 'manual', 'done', now(), ${JSON.stringify({ mcap_usd: { v: 12_500, s: "dex", st: "landed" } })}::jsonb)`);
    expect((await syncConf80(db)).locked).toBe(0);
    expect(await lock(B)).toBeUndefined();
    await db.execute(sql`UPDATE tokens SET last_mcap_usd=12500,price_at=now(),last_checked_at=now() WHERE mint=${B}`);await seedReceipt(B);
    const out = await syncConf80(db);
    expect(out.locked).toBe(1);
    const l = (await lock(B))!;
    expect(Number(l.entry_mcap_usd)).toBe(12_500);
    expect(l.mcap_source).toBe("token");
  });

  it("old locks without mcap_source get no min-MC check (pre-rule)", () => {
    const d = buildLockDecision({ confidence: 86, mcap_usd: 8_700 }, null, { mcap_source: null });
    expect(d.checks.some((x) => x.key === "min_mcap")).toBe(false);
  });
});
