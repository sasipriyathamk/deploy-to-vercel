import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { flushMultiIntelAlerts, refreshMultiIntel, runMultiIntelStep } from "@/lib/multi-intel";
import { captureLockEntries } from "@/lib/intel/capture";
import { INTEL_MAX_MCAP_USD, isLogOnly } from "@/lib/intel/gate";
import { cardFromRow, loadIntelCards } from "@/lib/intel/load";
import { intelStats, statBlock } from "@/lib/intel/stats";
import type { IntelCard } from "@/lib/intel/types";

const card = (o: Partial<IntelCard>): IntelCard => ({
  m: "M", s: "S", n: null, img: null, at: 0, n0: 2, n1: 2, e: 10_000, c: 10_000, pk: null, pt: null, lq: 5_000, cf: 80, ob: null, d: false, ap: false, lk: false, lc: null, ta: null, so: "multi", lo: false, ...o,
});

describe("the $15M entry cap (pure)", () => {
  it("cap is $15,000,000. Exactly $15M is inside, one dollar over is log only, unknown is not log only", () => {
    expect(INTEL_MAX_MCAP_USD).toBe(15_000_000);
    expect(isLogOnly(15_000_000)).toBe(false);
    expect(isLogOnly(15_000_001)).toBe(true);
    expect(isLogOnly(11_000)).toBe(false);
    expect(isLogOnly(null)).toBe(false);
  });
  it("cardFromRow marks the card from the frozen ENTRY MC only; a later move above the cap changes nothing", () => {
    const base = { mint: "M", entry_at: new Date(1000), live_mcap: 2_000_000, live_liq: 90_000, live_at: new Date(5000) };
    expect(cardFromRow({ ...base, entry_mcap_usd: 590_000 }).lo).toBe(false);   // crossed 15M after entry: still counts
    expect(cardFromRow({ ...base, entry_mcap_usd: 15_000_000 }).lo).toBe(false);
    expect(cardFromRow({ ...base, entry_mcap_usd: 15_650_000 }).lo).toBe(true);
  });
  it("log-only entries are in no stat block, win rate, hit rate or count; a card that crossed 15M after entry still is", () => {
    const counted = [
      card({ m: "a", e: 20_000, c: 40_000, pk: 60_000 }),                       // sticky win, hit 2x
      card({ m: "b", e: 20_000, c: 10_000 }),                                    // still watched, no 2x: pending, not a loss
      card({ m: "c", e: 500_000, c: 900_000, pk: 950_000 }),                     // crossed 15M after entry: counts; 1.9x, still watched: pending
    ];
    const logged = [card({ m: "x", e: 15_700_000, c: 2_000_000, pk: 2_500_000, lo: true }), card({ m: "y", e: 16_000_000, c: 1, d: true, lo: true })];
    const b = statBlock([...counted, ...logged]);
    expect(b).toMatchObject({ total: 3, scored: 1, wins: 1, hit2x: 1, dead: 0 });
    expect(b.winRate).toBe(100);
    expect(statBlock(counted)).toEqual(b);
    const s = intelStats([...counted, ...logged].map((c) => ({ ...c, at: 1_000 })), 1_000);
    expect(s.logOnly).toBe(2);
    expect(s.all.total).toBe(3);
    expect(s.today.total).toBe(3);
  });
  it("approx and stale are counted, never silently dropped", () => {
    const now = 10_000_000;
    const b = statBlock([card({ ap: true, ob: now - 10_000 }), card({ ob: now - 2 * 3_15_000_000 }), card({ d: true, c: null, ob: now - 5 * 3_15_000_000 })], now);
    expect(b.total).toBe(3);
    expect(b.approx).toBe(1);
    expect(b.stale).toBe(1);   // the dead one is not "stale", it is a loss
    expect(b.dead).toBe(1);
  });
});

describe("log only: logged, never alerted", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const W = (n: number) => `Wal${n}`.padEnd(44, "x");
  const M = (s: string) => `${s}1111111111111111111111111111111111111pump`.slice(0, 44);
  const min = (m: number) => new Date(Date.now() + m * 60_000);
  let n = 0;
  const sent: { title: string }[] = [];
  const fetcher = (async (_u: unknown, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response("ok", { status: 200 }); }) as unknown as typeof fetch;
  const flush = () => flushMultiIntelAlerts(db, { fetcher });
  const step = async () => { vi.stubGlobal("fetch", fetcher); try { return await runMultiIntelStep(db); } finally { vi.unstubAllGlobals(); } };
  const buy = async (w: number, mint: string) => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs) VALUES (${`c${n}`}, ${W(w)}, ${mint}, 'buy', false, ${min(-5)}, ${min(-5)}, '{}')`);
  };
  const tok = async (mint: string, conf: number, mcap: number) => {await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at, price_at, last_price_usd)
    VALUES (${mint}, ${mint.slice(0, 4)}, 'watching', 50, ${conf}, ${mcap}, now(), now(), 0.00003) ON CONFLICT (mint) DO UPDATE SET confidence = ${conf}, last_mcap_usd = ${mcap}, last_checked_at = now(), price_at = now()`);
    await db.execute(sql`UPDATE tokens SET mcap_at=price_at,market_receipt=jsonb_build_object('v',1,'mint',mint,'baseMint',mint,'pool','test-pool','scope','pool','source','dexscreener','observedAt',floor(extract(epoch from price_at)*1000)::bigint,'receivedAt',floor(extract(epoch from price_at)*1000)::bigint,'clockKind','provider_received','status','valid','capOrigin','dexscreener.marketCap','fields',jsonb_build_object('price',last_price_usd,'mc',last_mcap_usd,'liq',last_liq_usd,'volH1',last_vol_h1,'changeH1',last_price_change_h1)) WHERE mint=${mint}`);};
  const rows = async (mint: string) => asRows<{ tier: number; status: string }>(await db.execute(sql`SELECT tier, status FROM intel_alerts WHERE mint = ${mint} ORDER BY tier`)).map((r) => `${r.tier}:${r.status}`);
  const entry = async (mint: string) => asRows<{ entry_mcap_usd: number; excluded_at: string | null }>(await db.execute(sql`SELECT entry_mcap_usd, excluded_at FROM intel_entries WHERE mint = ${mint}`))[0];

  beforeAll(async () => {
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4, 5]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    process.env.NTFY_TOPIC = "keel-test";
    process.env.INTEL_LOCK_FROM_MS = "0";
  }, 30_000);
  afterAll(async () => { delete process.env.NTFY_TOPIC; delete process.env.INTEL_LOCK_FROM_MS; await client.close(); });

  it("2+ wallets with entry MC $15.75M: entry is logged and shown as log only, but NO entry alert and NO upgrade alerts", async () => {
    const A = M("Big1");
    await tok(A, 85, 15_750_000);
    await buy(1, A); await buy(2, A); await refreshMultiIntel(db);
    await step();
    expect((await entry(A))?.entry_mcap_usd).toBe(15_750_000);
    expect((await loadIntelCards(db)).find((c) => c.m === A)?.lo).toBe(true);
    expect((await flush()).sent).toBe(0);
    expect(sent).toHaveLength(0);
    expect(await rows(A)).toEqual(["0:covered", "2:covered", "3:covered", "4:covered"]);
    await buy(3, A); await buy(4, A); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(0);
    expect((await step())?.sent).toBe(0);
    expect(sent).toHaveLength(0);
    expect(await rows(A)).toEqual(["0:covered", "2:covered", "3:covered", "4:covered"]);
  });

  it("MC exactly $15M is inside the band: it alerts normally", async () => {
    const B = M("Edge");
    await tok(B, 85, 15_000_000);
    await buy(1, B); await buy(2, B); await refreshMultiIntel(db);
    const before = sent.length;
    await step();   // the step captures the entry and flushes its alert
    expect((await loadIntelCards(db)).find((c) => c.m === B)?.lo).toBe(false);
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)!.title).toContain("Edge");
    expect(await rows(B)).toEqual(["0:sent", "2:covered"]);
    expect((await flush()).sent).toBe(0);   // dedupe intact
  });

  it("entry under the cap that later runs above $15M still counts and still gets its upgrade alert", async () => {
    const C = M("Runr");
    await tok(C, 85, 300_000);
    await buy(1, C); await buy(2, C); await refreshMultiIntel(db);
    await step();
    const before = sent.length;
    await tok(C, 85, 16_000_000);
    await buy(3, C); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(1);
    expect(sent).toHaveLength(before + 1);
    expect(sent.at(-1)!.title).toContain("Keel Intel updated");
    expect((await loadIntelCards(db)).find((c) => c.m === C)?.lo).toBe(false);
    expect((await flush()).sent).toBe(0);
  });

  it("an existing over-cap entry that was already alerted gets no upgrade", async () => {
    const D = M("Old6");
    await tok(D, 85, 400_000);
    await buy(1, D); await buy(2, D); await refreshMultiIntel(db);
    await step();
    await flush();
    // pretend the entry was frozen above the cap and already sent (the six live entries are like this)
    await db.execute(sql`ALTER TABLE intel_entries DISABLE TRIGGER USER`);
    await db.execute(sql`UPDATE intel_entries SET entry_mcap_usd = 15900000 WHERE mint = ${D}`);
    const before = sent.length;
    await buy(3, D); await refreshMultiIntel(db);
    expect((await flush()).sent).toBe(0);
    expect(sent).toHaveLength(before);
    expect(await rows(D)).toEqual(["0:sent", "2:covered"]);
  });

  it("a high-conf lock at MC $15.7M is logged as a lock entry, with no alert", async () => {
    const E = M("LockB");
    await tok(E, 90, 15_700_000);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_price_usd) VALUES (${E}, 'LKB', ${new Date()}, 90, 15700000, 0.0007)`);
    expect((await captureLockEntries(db)).entries).toBe(1);
    expect((await loadIntelCards(db)).find((c) => c.m === E)).toMatchObject({ lo: true, so: "lock" });
    const before = sent.length;
    expect((await flush()).sent).toBe(0);
    expect(sent).toHaveLength(before);
    expect(await rows(E)).toEqual(["0:covered", "2:covered", "3:covered", "4:covered"]);
  });

  it("under $11K is still not entered", async () => {
    const F = M("Tiny");
    await tok(F, 90, 9_000);
    await buy(1, F); await buy(2, F); await refreshMultiIntel(db);
    await step();
    expect(await entry(F)).toBeUndefined();
  });
});
