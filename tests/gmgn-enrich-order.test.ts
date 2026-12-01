import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { runGmgnStep } from "@/lib/gmgn/step";
import { createdAtOf, syncLifecycles } from "@/lib/lifecycle/sync";
import { classifyArchetype } from "@/lib/logic/lifecycle";

describe("age fallback", () => {
  it("uses GMGN createdAt, else DexScreener pair_created_at, else null", () => {
    const now = new Date("2026-11-29T12:00:00Z");
    const gm = createdAtOf({ createdAt: 1795860000 }, new Date("2020-01-01"));      // seconds
    expect(gm!.toISOString()).toBe(new Date(1795860000 * 1000).toISOString());
    expect(createdAtOf(null, new Date("2026-11-29T10:00:00Z"))!.toISOString()).toBe("2026-11-29T10:00:00.000Z");
    expect(createdAtOf({}, "2026-11-29T10:00:00Z")).not.toBeNull();
    expect(createdAtOf({ createdAt: null }, null)).toBeNull();
    expect(classifyArchetype(createdAtOf(null, new Date("2026-11-29T10:00:00Z")), now).archetype).toBe("fresh");
    expect(classifyArchetype(null, now).archetype).toBe("unknown");
  });
});

describe("GMGN enrich queue order", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const asked: string[] = [];
  const mint = (c: string) => c.repeat(4) + "3".repeat(36) + "pump";
  const old = (m: number) => new Date(Date.now() - m * 60_000);
  const tok = async (m: string, sym: string, conf: number, gmgn: boolean, gmgnAtMin: number | null, vol = 0) => {
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_vol_m5, last_vol_h1, gmgn, gmgn_at)
      VALUES (${m}, ${sym}, 'watching', 50, ${conf}, 20000, ${vol}, ${vol}, ${gmgn ? JSON.stringify({ src: "info", at: 1 }) : null}::jsonb, ${gmgnAtMin == null ? null : old(gmgnAtMin)})`);
  };
  beforeAll(async () => {
    await applyMigrations(db as never);
    process.env.GMGN_API_KEY = "test";
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith("/market/rank")) return new Response(JSON.stringify({ code: 0, data: { rank: [] } }), { status: 200 });
      asked.push(url.searchParams.get("address")!);
      return new Response(JSON.stringify({ code: 0, data: { price: { price: "0.00002" }, circulating_supply: "1000000000", stat: { holder_count: 50 } } }), { status: 200 });
    });
  });
  afterAll(async () => { vi.unstubAllGlobals(); delete process.env.GMGN_API_KEY; await client.close(); });

  it("stale locked/Intel (>12h) go before never-fetched, then refreshes; below-70 without a spike stays out; caps unchanged", async () => {
    const REF1 = mint("a"), REF2 = mint("b"), NEW72 = mint("c"), NEW71 = mint("d"), NEW50 = mint("e"), NEWSPIKE = mint("f"), STALE = mint("g");
    await tok(REF1, "REF1", 95, true, 30);      // refresh, highest conf
    await tok(REF2, "REF2", 90, true, 30);
    await tok(NEW72, "NEW72", 72, false, null);  // never fetched
    await tok(NEW71, "NEW71", 71, false, null);
    await tok(NEW50, "NEW50", 50, false, null);  // below 70, no spike: not eligible
    await tok(NEWSPIKE, "SPIKE", 40, false, null, 20_000); // below 70 but a volume spike: eligible
    await tok(STALE, "STALE", 70, true, 13 * 60); // locked, gmgn 13h stale; recent score row so watch skips it
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence) VALUES (${STALE}, 'STALE', now() - interval '30 hours', 80)`);
    await db.execute(sql`INSERT INTO token_score_history (mint, source, observed_at) VALUES (${STALE}, 'rank', now() - interval '5 minutes')`);
    // m5 vol 20000 with h1 vol 20000: 20000*12 >= 3*20000 -> spike
    const r = await runGmgnStep(db as never, Date.now() + 60_000);
    expect(r.calls).toBeLessThanOrEqual(1 + 6);                       // one list pull + 6 enrich slots
    expect(asked[0]).toBe(STALE);                                      // stale locked/Intel first
    expect(asked.slice(1, 4)).toEqual([NEW72, NEW71, NEWSPIKE]);       // then never-fetched
    expect(asked.slice(4)).toEqual([REF1, REF2]);                      // then higher-conf refreshes
    expect(asked).not.toContain(NEW50);
  }, 30_000);

  it("once first fetches are done, refreshes resume highest conf first", async () => {
    asked.length = 0;
    await db.execute(sql`UPDATE tokens SET gmgn_at = ${old(30)} WHERE gmgn IS NOT NULL`);
    await db.execute(sql`UPDATE tokens SET gmgn_at = now() WHERE symbol IN ('NEW72','NEW71','SPIKE','STALE')`);
    await db.execute(sql`INSERT INTO gmgn_state (k, v) VALUES ('last_list_at', ${String(Date.now())}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`);
    await runGmgnStep(db as never, Date.now() + 60_000);
    expect(asked.slice(0, 2)).toEqual([mint("a"), mint("b")]);
  }, 30_000);
});

describe("unknown-age pass", () => {
  it("resolves a stuck unknown archetype from pair_created_at without touching the score", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await applyMigrations(db as never);
    const m = "S".repeat(40) + "pump";
    const created = new Date(Date.now() - 3 * 3_600_000);
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, pair_created_at) VALUES (${m}, 'STK', 'archived', 61, NULL, 20000, ${created})`);
    await db.execute(sql`INSERT INTO token_lifecycle (mint, archetype) VALUES (${m}, 'unknown')`);
    await syncLifecycles(db as never);
    const lc = (await db.execute(sql`SELECT archetype FROM token_lifecycle WHERE mint = ${m}`)) as unknown as { rows: { archetype: string }[] };
    const tk = (await db.execute(sql`SELECT score FROM tokens WHERE mint = ${m}`)) as unknown as { rows: { score: number }[] };
    expect(lc.rows[0].archetype).toBe("fresh");
    expect(Number(tk.rows[0].score)).toBe(61);
    await client.close();
  }, 30_000);
});

describe("GMGN watch refresh for locked tokens", () => {
  it("writes a 'watch' score row for a locked token off the rank list; under-24h first, still-watching past 24h next, skips fresh and archived >24h", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await applyMigrations(db as never);
    const asked: string[] = [];
    process.env.GMGN_API_KEY = "test";
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith("/market/rank")) return new Response(JSON.stringify({ code: 0, data: { rank: [] } }), { status: 200 });
      asked.push(url.searchParams.get("address")!);
      return new Response(JSON.stringify({ code: 0, data: { price: { price: "0.00001" }, circulating_supply: "1000000000", stat: { holder_count: 80 } } }), { status: 200 });
    });
    const m = (c: string) => c.repeat(40) + "pump";
    const STALE = m("W"), FRESH = m("X"), OLD = m("Y"), KEPT = m("Z");
    for (const [mint, lockedH] of [[STALE, 3], [FRESH, 2], [OLD, 30]] as const) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, gmgn_at) VALUES (${mint}, 'T', 'archived', 40, 55, 9000, now() - interval '1 hour')`);
      await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence) VALUES (${mint}, 'T', now() - (${lockedH} * interval '1 hour'), 87)`);
      await db.execute(sql`INSERT INTO token_score_history (mint, source, observed_at) VALUES (${mint}, 'rank', now() - interval '3 hours')`);
    }
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, gmgn_at) VALUES (${KEPT}, 'K', 'watching', 40, 55, 9000, now() - interval '2 hours')`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence) VALUES (${KEPT}, 'K', now() - interval '30 hours', 80)`);
    await db.execute(sql`INSERT INTO token_score_history (mint, source, observed_at) VALUES (${KEPT}, 'rank', now() - interval '2 hours')`);
    await db.execute(sql`INSERT INTO token_score_history (mint, source, observed_at) VALUES (${FRESH}, 'rank', now() - interval '5 minutes')`);
    const r = await runGmgnStep(db as never, Date.now() + 60_000);
    expect(r.watched).toBe(2);
    expect(asked).toEqual([STALE, KEPT]);
    const rows = (await db.execute(sql`SELECT source, holder_count FROM token_score_history WHERE mint = ${STALE} ORDER BY observed_at DESC LIMIT 1`)) as unknown as { rows: { source: string; holder_count: number }[] };
    expect(rows.rows[0]).toMatchObject({ source: "watch", holder_count: 80 });
    vi.unstubAllGlobals(); delete process.env.GMGN_API_KEY; await client.close();
  }, 30_000);
});
