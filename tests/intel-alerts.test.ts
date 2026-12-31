import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { flushMultiIntelAlerts, refreshMultiIntel, runMultiIntelStep } from "@/lib/multi-intel";
import { flushIntelAlerts } from "@/lib/intel/alerts";
import { captureLockEntries } from "@/lib/intel/capture";
import { loadIntelCards } from "@/lib/intel/load";
import { INTEL_LOCK_MIN_CONF } from "@/lib/intel/gate";
import { tierLabel, tierOf } from "@/lib/intel/tier";

const W = (n: number) => `Wal${n}`.padEnd(44, "x");
const M = (s: string) => `${s}1111111111111111111111111111111111111pump`.slice(0, 44);
const min = (m: number) => new Date(Date.now() + m * 60_000);

describe("tiers (pure)", () => {
  it("2 Good, 3 Very Good, 4+ Strong candidate; below 2 none", () => {
    expect([0, 1, 2, 3, 4, 7].map(tierOf)).toEqual([0, 0, 2, 3, 4, 4]);
    expect([1, 2, 3, 4].map(tierLabel)).toEqual([null, "Good", "Very Good", "Strong candidate"]);
  });
});

describe("Keel Intel entry paths and one-alert-per-token", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  let n = 0;
  const sent: { title: string; message: string }[] = [];
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response("ok", { status: 200 });
  }) as unknown as typeof fetch;
  const buy = async (w: number, mint: string, ageMin = 5) => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs)
      VALUES (${`s${n}`}, ${W(w)}, ${mint}, 'buy', false, ${min(-ageMin)}, ${min(-ageMin)}, '{}')`);
  };
  const tok = async (mint: string, conf: number, mcap = 30_000) => {await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at, price_at, last_price_usd)
    VALUES (${mint}, ${mint.slice(0, 4)}, 'watching', 50, ${conf}, ${mcap}, now(), now(), 0.00003) ON CONFLICT (mint) DO UPDATE SET confidence = ${conf}, last_mcap_usd = ${mcap}, last_checked_at = now(), price_at = now()`);
    await db.execute(sql`UPDATE tokens SET mcap_at=price_at,market_receipt=jsonb_build_object('v',1,'mint',mint,'baseMint',mint,'pool','test-pool','scope','pool','source','dexscreener','observedAt',floor(extract(epoch from price_at)*1000)::bigint,'receivedAt',floor(extract(epoch from price_at)*1000)::bigint,'clockKind','provider_received','status','valid','capOrigin','dexscreener.marketCap','fields',jsonb_build_object('price',last_price_usd,'mc',last_mcap_usd,'liq',last_liq_usd,'volH1',last_vol_h1,'changeH1',last_price_change_h1)) WHERE mint=${mint}`);};
  const lock = (mint: string, conf: number, mcap = 30_000, at = new Date()) => db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_price_usd)
    VALUES (${mint}, ${mint.slice(0, 4)}, ${at}, ${conf}, ${mcap}, 0.00003)`);
  const rows = async (mint: string) => asRows<{ tier: number; status: string }>(await db.execute(sql`SELECT tier, status FROM intel_alerts WHERE mint = ${mint} ORDER BY tier`)).map((r) => `${r.tier}:${r.status}`);
  const entry = async (mint: string) => asRows<{ entry_source: string; entry_count: number; excluded_at: string | null }>(await db.execute(sql`SELECT entry_source, entry_count, excluded_at FROM intel_entries WHERE mint = ${mint}`))[0];
  const flush = () => flushMultiIntelAlerts(db, { fetcher });
  const step = async () => { vi.stubGlobal("fetch", fetcher); try { return await runMultiIntelStep(db); } finally { vi.unstubAllGlobals(); } };
  const titles = () => sent.map((s) => s.title);

  beforeAll(async () => {
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4, 5]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    process.env.NTFY_TOPIC = "keel-test";
    process.env.INTEL_LOCK_FROM_MS = "0";
  }, 30_000);
  afterAll(async () => { delete process.env.NTFY_TOPIC; delete process.env.INTEL_LOCK_FROM_MS; await client.close(); });

  it("threshold is 85", () => { expect(INTEL_LOCK_MIN_CONF).toBe(85); });

  it("a lock at conf 85+ with MC >= $11K enters as source lock, alerts once with 'LOCK conf X', MC and links", async () => {
    const L = M("Lock");
    await tok(L, 86); await lock(L, 86, 30_000);
    expect((await flush()).sent).toBe(1);
    expect(await entry(L)).toMatchObject({ entry_source: "lock", entry_count: 0 });
    expect(titles()).toEqual(["🔥 KEEL · $Lock · LOCK conf 86"]);
    const p = sent[0]! as unknown as { message: string; click: string; actions: { url: string }[] };
    expect(p.message).toContain("LOCK conf 86 · MC $30.00k");
    expect(p.message).toContain("Keel Intel: 0");
    expect(p.click).toContain("gmgn.ai/sol/token/");
    expect(p.actions[0]!.url).toContain("dexscreener.com");
    expect(await rows(L)).toEqual(["0:sent"]);
    // every later tick: nothing
    expect((await flush()).sent).toBe(0);
    expect((await step())?.sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("does not enter on conf 84, on MC under $11K, on a lock older than the cutoff, or before the deploy moment", async () => {
    const a = M("Lo84"), b = M("LoMC"), c = M("Old1"), d = M("Pre1");
    await tok(a, 84); await lock(a, 84);
    await tok(b, 90, 9_000); await lock(b, 90, 9_000);
    await tok(c, 90); await lock(c, 90, 30_000, min(-120));
    await tok(d, 90); await lock(d, 90, 30_000, min(-5));
    process.env.INTEL_LOCK_FROM_MS = String(Date.now() + 60_000);   // "deploy" is in the future: every lock above is older
    try {
      expect((await captureLockEntries(db)).entries).toBe(0);
      await flush();
    } finally { process.env.INTEL_LOCK_FROM_MS = "0"; }
    for (const m of [a, b, c, d]) expect(await entry(m)).toBeUndefined();
    expect(sent).toHaveLength(1);
    await db.execute(sql`DELETE FROM conf80_locks WHERE mint IN (${a}, ${b}, ${c}, ${d})`);
  });

  it("locked first, wallets later: one upgrade per tier (Good at 2, Very Good at 3, Strong at 4), never repeated", async () => {
    const L = M("Lock");   // entered via lock at 0 wallets
    await buy(1, L); await buy(2, L); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles()[1]).toBe("🔥 Keel Intel updated · Good · $Lock");
    expect((sent[1] as unknown as { message: string }).message).toContain("Keel Intel updated: Good (2+ wallets)");
    expect((await flush()).sent).toBe(0);
    await buy(3, L); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles()[2]).toBe("🔥 Keel Intel updated · Very Good · $Lock");
    await buy(4, L); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles()[3]).toBe("🔥 Keel Intel updated · Strong candidate · $Lock");
    await buy(5, L); await refreshMultiIntel(db);      // 5 wallets: still tier 4, nothing new
    expect((await flush()).sent).toBe(0);
    expect((await step())?.sent).toBe(0);
    expect(await rows(L)).toEqual(["0:sent", "2:sent", "3:sent", "4:sent"]);
    expect(sent).toHaveLength(4);
  });

  it("multi entry at 3 wallets covers tiers 2 and 3, and only a later 4th wallet alerts (Strong)", async () => {
    const X = M("Mult");
    await tok(X, 80);
    await buy(1, X); await buy(2, X); await buy(3, X); await refreshMultiIntel(db);
    const before = sent.length;
    expect((await flush()).sent).toBe(1);
    expect(titles()[before]).toBe("🔥 KEEL · $Mult");
    expect((sent[before] as unknown as { message: string }).message).toContain("Keel Intel: 3");
    expect(await rows(X)).toEqual(["0:sent", "2:covered", "3:covered"]);
    expect(await entry(X)).toMatchObject({ entry_source: "multi", entry_count: 3 });
    expect((await flush()).sent).toBe(0);
    await buy(4, X); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles()[before + 1]).toBe("🔥 Keel Intel updated · Strong candidate · $Mult");
    expect((await flush()).sent).toBe(0);
  });

  it("a jump from 2 to 4 wallets sends ONE upgrade (Strong), the tier in between is covered", async () => {
    const J = M("Jump");
    await tok(J, 80);
    await buy(1, J); await buy(2, J); await refreshMultiIntel(db);
    await flush();
    const before = sent.length;
    await buy(3, J); await buy(4, J); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles().slice(before)).toEqual(["🔥 Keel Intel updated · Strong candidate · $Jump"]);
    expect(await rows(J)).toEqual(["0:sent", "2:covered", "3:covered", "4:sent"]);
  });

  it("a lock token that is already in Intel never double-enters or double-alerts; it is just tagged by source", async () => {
    const D = M("Dupe");   // multi entry first, lock afterwards
    await tok(D, 80);
    await buy(1, D); await buy(2, D); await refreshMultiIntel(db);
    await flush();
    const before = sent.length;
    await lock(D, 90);
    expect((await flush()).sent).toBe(0);
    expect((await captureLockEntries(db)).entries).toBe(0);
    expect(sent).toHaveLength(before);
    expect(await entry(D)).toMatchObject({ entry_source: "multi" });
    const T = M("Both");   // lock and 2 wallets at the same time: one entry, one alert
    await tok(T, 90); await buy(1, T); await buy(2, T); await refreshMultiIntel(db); await lock(T, 90);
    const b2 = sent.length;
    await flush(); await flush(); await step();
    expect(sent.length - b2).toBe(1);
  });

  it("tier and source are on the cards", async () => {
    const cards = await loadIntelCards(db);
    const by = Object.fromEntries(cards.map((c) => [c.m, c]));
    expect(by[M("Lock")]).toMatchObject({ so: "lock", n0: 0, n1: 5 });
    expect(by[M("Mult")]).toMatchObject({ so: "multi", n0: 3, n1: 4 });
  });

  it("an excluded token never re-alerts through either path, even with more wallets or a lock", async () => {
    const E = M("Excl");
    await tok(E, 70);
    await buy(1, E); await buy(2, E); await refreshMultiIntel(db);
    await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_count, snapshot, excluded_at, excluded_reason) VALUES (${E}, now(), 2, '{"conf":70}'::jsonb, now(), 'frozen conf below 77')`);
    await db.execute(sql`INSERT INTO intel_alerts (mint, tier, kind, status, source) VALUES (${E}, 0, 'entry', 'sent', 'multi')`);
    await lock(E, 95);
    const before = sent.length;
    await buy(3, E); await buy(4, E); await refreshMultiIntel(db);
    await flush(); await step();
    expect(sent).toHaveLength(before);
  });

  it("CEO case: legacy multi:2 and multi:3 already sent, token entered long ago: nothing repeats, only a 4th wallet alerts", async () => {
    const C = M("CEOx");
    await tok(C, 86);
    await buy(1, C, 600); await buy(2, C, 590); await buy(3, C, 20); await refreshMultiIntel(db);
    // state after the migration seed: entry sent, tiers 2 and 3 covered
    await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_count, snapshot) VALUES (${C}, now() - interval '10 hours', 2, '{"conf":86}'::jsonb)`);
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at) VALUES (${C}, 'multi:2', 'sent', 1, now(), now()), (${C}, 'multi:3', 'sent', 1, now(), now())`);
    const before = sent.length;
    expect((await flush()).sent).toBe(0);               // legacy rows alone already cover entry and tiers 2-3
    expect(sent).toHaveLength(before);
    await buy(4, C); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(titles()[before]).toContain("Strong candidate");
    expect((await flush()).sent).toBe(0);
  });

  it("two overlapping ticks cannot both send: the (mint, tier) row is a lease", async () => {
    const R = M("Race");
    await tok(R, 90); await lock(R, 90);
    const before = sent.length;
    await Promise.all([flushMultiIntelAlerts(db, { fetcher }), flushMultiIntelAlerts(db, { fetcher })]);
    expect(sent.length - before).toBe(1);
    await expect(db.execute(sql`INSERT INTO intel_alerts (mint, tier, kind) VALUES (${R}, 0, 'entry')`)).rejects.toThrow();   // hard unique
    await expect(db.execute(sql`INSERT INTO intel_alerts (mint, tier, kind) VALUES (${R}, 5, 'upgrade')`)).rejects.toThrow();   // tier check
  });

  it("a failed push is retried (same row), then sent once, and upgrades wait for the entry alert", async () => {
    const F = M("Fail");
    await tok(F, 90); await lock(F, 90);
    const failing = (async () => { throw new Error("net"); }) as unknown as typeof fetch;
    const r1 = await flushIntelAlertsAfterCapture(failing);
    expect(r1.sent).toBe(0);
    expect(await rows(F)).toEqual(["0:failed"]);
    await buy(1, F); await buy(2, F); await refreshMultiIntel(db);
    expect((await flushIntelAlerts(db, { fetcher: failing })).sent).toBe(0);   // entry still unsent, no upgrade yet
    const before = sent.length;
    expect((await flush()).sent).toBe(1);                                      // the late entry already reports 2 wallets, so tier 2 is covered, not re-sent
    expect(titles().slice(before)).toEqual(["🔥 KEEL · $Fail · LOCK conf 90"]);
    expect((sent[before] as unknown as { message: string }).message).toContain("Keel Intel: 2");
    expect((await flush()).sent).toBe(0);
    expect(await rows(F)).toEqual(["0:sent", "2:covered"]);
  });

  async function flushIntelAlertsAfterCapture(f: typeof fetch) {
    await captureLockEntries(db);
    return flushIntelAlerts(db, { fetcher: f });
  }
});
