import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { resetProviderGatesForTests } from "@/lib/market";
import { candleHigh, ohlcvRequest, parseOhlcv, peakSince } from "@/lib/live/ohlcv";
import { loadFreshSurvival } from "@/lib/ui/fresh-survival";
import { orderForOhlcv, runLiveStep, supplyOf } from "@/lib/live/step";
import { overlayRows, agoShort } from "@/lib/live/overlay";
import type { TokenRow } from "@/lib/tokens/view";

const T0 = Date.parse("2026-11-28T06:00:00Z") / 1000;
const row = (min: number, o: number, h: number, l: number, c: number, v = 100) => [T0 + min * 60, o, h, l, c, v];

describe("ohlcv helpers", () => {
  it("parses newest-first payloads oldest-first and drops malformed rows", () => {
    const c = parseOhlcv({ data: { attributes: { ohlcv_list: [row(2, 1, 2, 1, 2), [T0, "x", 1, 1, 1], row(1, 1, 3, 1, 2), row(1, 1, 3, 1, 2), null] } } });
    expect(c.map((x) => x.t)).toEqual([(T0 + 60) * 1000, (T0 + 120) * 1000]);
    expect(parseOhlcv(null)).toEqual([]);
    expect(parseOhlcv({ data: { attributes: {} } })).toEqual([]);
  });
  it("peak = max candle high since the anchor, ignoring candles that ended before it", () => {
    const c = parseOhlcv({ data: { attributes: { ohlcv_list: [row(0, 1, 9, 1, 2), row(1, 2, 4, 2, 3), row(2, 3, 6, 3, 5)] } } });
    expect(peakSince(c, (T0 + 90) * 1000, 60_000)).toEqual({ high: 6, at: (T0 + 120) * 1000 });
    expect(peakSince(c, (T0 + 30) * 1000, 60_000)?.high).toBe(9);
    expect(peakSince(c, (T0 + 10_000) * 1000, 60_000)).toBeNull();
  });
  it("rejects a one-candle wick >10x its body (bad print)", () => {
    const [bad] = parseOhlcv({ data: { attributes: { ohlcv_list: [row(0, 1, 50, 1, 2)] } } });
    expect(candleHigh(bad!)).toBe(2);
    const [ok] = parseOhlcv({ data: { attributes: { ohlcv_list: [row(0, 1, 9, 1, 2)] } } });
    expect(candleHigh(ok!)).toBe(9);
  });
  it("picks the finest candle size that still reaches back, max 1000 candles", () => {
    const now = Date.now();
    expect(ohlcvRequest(now - 3 * 3_600_000, now)).toMatchObject({ timeframe: "minute", aggregate: 1 });
    expect(ohlcvRequest(now - 30 * 3_600_000, now)).toMatchObject({ timeframe: "minute", aggregate: 5 });
    expect(ohlcvRequest(now - 5 * 86_400_000, now)).toMatchObject({ timeframe: "minute", aggregate: 15 });
    expect(ohlcvRequest(now - 20 * 86_400_000, now)).toMatchObject({ timeframe: "hour", aggregate: 1 });
    expect(ohlcvRequest(now - 900 * 86_400_000, now).limit).toBe(1000);
  });
  it("pump supply is 1B; otherwise MC/price", () => {
    expect(supplyOf("AAApump", 5, 1)).toBe(1e9);
    expect(supplyOf("AAA", 50, 0.5)).toBe(100);
    expect(supplyOf("AAA", null, 0.5)).toBeNull();
  });
  it("formats ages", () => {
    expect(agoShort(1000, 41_000)).toBe("40s ago");
    expect(agoShort(0, 5 * 60_000)).toBe("5m ago");
    expect(agoShort(null, 1)).toBe("—");
  });
});

describe("live peaks step", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const SP = "SPSCtestMint1111111111111111111111111pump"; // pump mint, graduated pool
  const NP = "NoPooLMint11111111111111111111111111111pump"; // curve-only: GT 404
  const RL = "RateLimited11111111111111111111111111111pump";
  const calls: string[] = [];
  let ohlcv: Record<string, unknown> = {};
  let gtStatus: Record<string, number> = {};
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const pair = (mint: string, addr: string, price: string, mcap: number) => ({
    dexId: "pumpswap", pairAddress: addr, baseToken: { address: mint, symbol: "T", name: "T" }, quoteToken: { address: "So111", symbol: "SOL" },
    info:{imageUrl:"https://example.org/token.png"}, priceUsd: price, marketCap: mcap, fdv: mcap, liquidity: { usd: 20_000 }, volume: { m5: 1, h1: 2, h24: 3 }, txns: { m5: { buys: 1, sells: 1 }, h1: { buys: 2, sells: 2 } },
  });
  async function fakeFetch(input: string | URL | Request): Promise<Response> {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.includes("api.dexscreener.com/tokens/v1/solana/")) {
      const mints = url.split("/").pop()!.split(",");
      const pairs = mints.map((m) => pair(m, `POOL_${m.slice(0, 6)}`, m === SP ? "0.0001" : "0.00002", m === SP ? 100_000 : 20_000));
      return json(pairs);
    }
    const m = url.match(/pools\/POOL_([^/]+)\/ohlcv/);
    if (m) {
      const key = [SP, NP, RL].find((x) => x.startsWith(m[1]!))!;
      const status = gtStatus[key] ?? 200;
      if (status !== 200) return json({ errors: [] }, status);
      return json(ohlcv[key]);
    }
    throw new Error(`unexpected fetch ${url}`);
  }
  const candlesOf = (rows: unknown[][]) => ({ data: { attributes: { ohlcv_list: [...rows].reverse() } } });

  beforeAll(async () => {
    delete process.env.HELIUS_API_KEY;
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    await applyMigrations(db);
  }, 60_000);
  afterAll(async () => { vi.unstubAllGlobals(); await client.close(); });
  beforeEach(async () => {
    resetProviderGatesForTests();
    calls.length = 0;
    gtStatus = {};
    await db.execute(sql`DELETE FROM provider_slots`);
    await db.execute(sql`DELETE FROM provider_calls`);
    await db.execute(sql`DELETE FROM market_cache`);
    await db.execute(sql`DELETE FROM price_tracker`);
    await db.execute(sql`DELETE FROM conf80_locks`);
    await db.execute(sql`DELETE FROM tokens`);
    const tok = (mint: string) => db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, entry_at, first_alert_at, entry_price_usd, entry_mcap_usd,
        first_alert_price_usd, first_alert_mcap_usd, last_price_usd, last_mcap_usd, ath_price_usd, ath_mcap_usd, ath_at, ath_gain_pct, gain_pct, last_checked_at, first_seen_at)
      VALUES (${mint}, 'T', 'watching', 80, 85, now() - interval '3 hours', now() - interval '3 hours', 0.00004, 40000, 0.00004, 40000, 0.00009, 90000, 0.00019, 190000,
        now() - interval '1 hour', 375, 125, now() - interval '20 minutes', now() - interval '4 hours')`);
    for (const m of [SP, NP, RL]) await tok(m);
    for (const m of [SP, NP, RL]) {
      await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_price_usd, entry_mcap_usd, cur_price_usd, cur_mcap_usd, gain_pct,
        peak_price_usd, peak_mcap_usd, peak_gain_pct, peak_at, min_confidence, last_updated_at)
        VALUES (${m}, 'T', now() - interval '3 hours', 85, 0.00004, 40000, 0.00009, 90000, 125, 0.00019, 190000, 375, now() - interval '1 hour', 80, now() - interval '20 minutes')`);
    }
    const base = Math.floor((Date.now() - 2 * 3_600_000) / 60_000) * 60; // seconds, 2h ago
    const mk = (mins: number[], highs: number[]) => candlesOf(mins.map((mm, i) => [base + mm * 60, 0.0001, highs[i]!, 0.00008, 0.00009, 500]));
    ohlcv = { [SP]: mk([0, 1, 2], [0.0002, 0.00027, 0.00015]), [NP]: mk([0], [0.0001]), [RL]: mk([0], [0.0001]) };
  });

  it("preserves the exact Fresh session key and revisits dormant sub-$5K locks in one batch", async () => {
    await db.execute(sql`UPDATE conf80_locks SET locked_at=date_trunc('second',now()) - interval '8 days' + interval '123456 microseconds',
      peak_gain_pct=10 WHERE mint IN (${SP},${NP})`);
    await db.execute(sql`UPDATE tokens SET status='archived', price_at=now()-interval '3 hours',
      last_mcap_usd=3000, last_price_usd=0.000003 WHERE mint IN (${SP},${NP})`);
    await db.execute(sql`INSERT INTO fresh_lifecycle_entries(mint,locked_at,tagged,prior_pool,pre_at,pre_dex)
      SELECT mint,locked_at,true,false,locked_at,'pumpfun' FROM conf80_locks WHERE mint IN (${SP},${NP})`);
    await db.execute(sql`INSERT INTO fresh_lifecycle_quotes(mint,locked_at,observed_at,source,dex,mc,pair_created_at)
      SELECT mint,locked_at,locked_at+v.delay,'dex_check','pumpswap',v.mc,locked_at+interval '1 minute'
      FROM fresh_lifecycle_entries CROSS JOIN (VALUES (interval '2 minutes',16000),(interval '12 minutes',1600),
        (interval '30 minutes',3500),(interval '58 minutes',8000),(interval '4 hours',17000)) AS v(delay,mc)`);
    const [stale]=await loadFreshSurvival(db);
    expect(stale.state).toBe("stale observation");
    expect(stale.reclaimAt).not.toBeNull();
    expect(stale.revivedAt).not.toBeNull();
    const run=await runLiveStep(db,{mints:[SP,NP],priceOnly:true});
    expect(run.priced).toBe(2);
    expect(calls.filter(c=>c.includes("dexscreener.com"))).toHaveLength(1);
    const current=await loadFreshSurvival(db);
    expect(current).toHaveLength(2);
    for (const fresh of current) {
      expect(fresh.samples[0].source).toBe("live_dex");
      expect(fresh.state).toBe("recovered");
    }
  });

  const lock = async (m: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM conf80_locks WHERE mint = ${m}`))[0]!;
  const token = async (m: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM tokens WHERE mint = ${m}`))[0]!;
  const tracker = async (m: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM price_tracker WHERE mint = ${m}`))[0];

  it("raises the lock and token peak to the candle high (SPSC case) and recomputes peak gain", async () => {
    const run = await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect(run.priced).toBe(1);
    expect(run.ohlcvCalls).toBe(1);
    const l = await lock(SP);
    expect(Number(l.peak_price_usd)).toBeCloseTo(0.00027, 8);
    expect(Number(l.peak_mcap_usd)).toBeCloseTo(190_000, 0); // candle price high is not an observed MC
    expect(l.peak_price_observed_at).toBeNull(); // bucket time, not exact high time
    expect(Number(l.peak_gain_pct)).toBeCloseTo((0.00027 / 0.00004 - 1) * 100, 3);
    const t = await token(SP);
    expect(Number(t.ath_price_usd)).toBeCloseTo(0.00027, 8);
    expect(Number(t.ath_gain_pct)).toBeCloseTo(575, 1);
    expect(t.price_at).not.toBeNull();
    expect(Number(t.last_price_usd)).toBe(0.0001); // live price from Dex
    expect(t.name).toBe("T");
    expect(t.image_url).toBe("https://example.org/token.png");
    const [quote]=asRows<Record<string,unknown>>(await db.execute(sql`SELECT * FROM diamond_latest_quotes WHERE mint=${SP}`));
    expect(quote).toMatchObject({mc:100000,price:0.0001,vol5:1,vol60:2,buys:1,sells:1});
    expect(quote.observed_at).toEqual(t.price_at);
    expect(Number(l.cur_price_usd)).toBe(0.0001);
    expect(Number(l.gain_pct)).toBeCloseTo(150, 3);
    const tr = (await tracker(SP))!;
    expect(tr.status).toBe("ok");
    expect(tr.pool_address).toBe("POOL_SPSCte");
    expect(calls.filter((u) => u.includes("ohlcv/minute")).length).toBe(1);
  });

  it("the peak never decreases when candles are lower than the stored peak", async () => {
    await db.execute(sql`UPDATE conf80_locks SET peak_price_usd = 0.0005, peak_mcap_usd = 500000, peak_gain_pct = 1150 WHERE mint = ${SP}`);
    await db.execute(sql`UPDATE tokens SET ath_price_usd = 0.0005, ath_mcap_usd = 500000, ath_gain_pct = 1150 WHERE mint = ${SP}`);
    await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect(Number((await lock(SP)).peak_price_usd)).toBe(0.0005);
    expect(Number((await lock(SP)).peak_gain_pct)).toBeCloseTo(1150, 3);
    expect(Number((await token(SP)).ath_price_usd)).toBe(0.0005);
  });

  it("re-reads only new candles on the next run and keeps the stored high", async () => {
    await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    const first = (await tracker(SP))!;
    // later run: only lower candles come back
    const base = Math.floor(Date.now() / 60_000) * 60;
    ohlcv[SP] = candlesOf([[base, 0.0001, 0.00012, 0.00009, 0.0001, 10]]);
    resetProviderGatesForTests();
    await db.execute(sql`DELETE FROM provider_slots`);
    await db.execute(sql`DELETE FROM market_cache`);
    await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000, force: true });
    const second = (await tracker(SP))!;
    expect(Number(second.high_usd)).toBeCloseTo(0.00027, 8);
    expect(new Date(second.high_at as string).getTime()).toBe(new Date(first.high_at as string).getTime());
    expect(new Date(second.last_candle_at as string).getTime()).toBeGreaterThan(new Date(first.last_candle_at as string).getTime());
    expect(Number((await lock(SP)).peak_price_usd)).toBeCloseTo(0.00027, 8);
  });

  it("a curve-only token (GeckoTerminal 404) is marked no_pool and retried later without touching its peak", async () => {
    gtStatus[NP] = 404;
    const run = await runLiveStep(db, { mints: [NP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect(run.noPool).toBe(1);
    const tr = (await tracker(NP))!;
    expect(tr.status).toBe("no_pool");
    expect(new Date(tr.next_try_at as string).getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect(Number((await lock(NP)).peak_price_usd)).toBe(0.00019);
    // price still refreshed from Dex
    expect(Number((await token(NP)).last_price_usd)).toBe(0.00002);
    const again = await runLiveStep(db, { mints: [NP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect(again.ohlcvCalls).toBe(0); // not due yet
  });

  it("a 429 stops further candle calls this run and does not count as a token failure", async () => {
    gtStatus[SP] = 429;
    gtStatus[RL] = 429;
    const run = await runLiveStep(db, { mints: [SP, RL], maxOhlcv: 5, deadline: Date.now() + 30_000 });
    expect(run.rateLimited).toBe(true);
    expect(run.ohlcvCalls).toBe(1);
    expect(await tracker(SP)).toBeUndefined();
    expect(await tracker(RL)).toBeUndefined();
    expect(Number((await lock(SP)).peak_price_usd)).toBe(0.00019);
  });

  it("a lock created after tracking began is re-read from the lock time once", async () => {
    await db.execute(sql`DELETE FROM conf80_locks WHERE mint = ${SP}`);
    await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect((await tracker(SP))!.lock_high_usd).toBeNull();
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_price_usd, entry_mcap_usd, peak_price_usd, peak_mcap_usd, peak_gain_pct, peak_at, last_updated_at)
      VALUES (${SP}, 'T', now() - interval '150 minutes', 85, 0.00004, 40000, 0.00009, 90000, 125, now() - interval '150 minutes', now())`);
    resetProviderGatesForTests();
    await db.execute(sql`DELETE FROM provider_slots`);
    await db.execute(sql`DELETE FROM market_cache`);
    await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000, force: true });
    expect(Number((await tracker(SP))!.lock_high_usd)).toBeCloseTo(0.00027, 8);
    expect(Number((await lock(SP)).peak_price_usd)).toBeCloseTo(0.00027, 8);
  });

  it("a graduated pool (new pool address) ends the no_pool wait and is read right away", async () => {
    await db.execute(sql`INSERT INTO price_tracker (mint, pool_address, status, ohlcv_checked_at, next_try_at, note)
      VALUES (${SP}, 'OLD_CURVE_POOL', 'no_pool', now() - interval '1 minute', now() + interval '19 minutes', 'curve')`);
    const run = await runLiveStep(db, { mints: [SP], maxOhlcv: 3, deadline: Date.now() + 30_000 });
    expect(run.ohlcvCalls).toBe(1);
    const tr = (await tracker(SP))!;
    expect(tr.status).toBe("ok");
    expect(tr.pool_address).toBe("POOL_SPSCte");
    expect(Number((await lock(SP)).peak_price_usd)).toBeCloseTo(0.00027, 8);
  });

  it("priceOnly makes no candle calls", async () => {
    const run = await runLiveStep(db, { mints: [SP], priceOnly: true, deadline: Date.now() + 30_000 });
    expect(run.priced).toBe(1);
    expect(calls.some((u) => u.includes("ohlcv"))).toBe(false);
    expect(Number((await token(SP)).last_price_usd)).toBe(0.0001);
  });

  it("orders never-checked locks first, then most overdue; skips tokens not yet due", () => {
    const now = Date.now();
    const mk = (mint: string, lockedH: number | null, checkedMinAgo: number | null, nextTry: Date | null = null) => ({
      mint, anchorAt: new Date(now - 3_600_000), entryAnchorAt: new Date(now - 3_600_000),
      lockedAt: lockedH == null ? null : new Date(now - lockedH * 3_600_000), checkedAt: checkedMinAgo == null ? null : new Date(now - checkedMinAgo * 60_000), nextTryAt: nextTry,
    }) as unknown as Parameters<typeof orderForOhlcv>[0][number];
    const out = orderForOhlcv([mk("watch", null, 100), mk("lockNew", 1, null), mk("lockFresh", 1, 1), mk("lockOverdue", 1, 30), mk("blocked", 1, 99, new Date(now + 60_000))], now);
    expect(out.map((t) => t.mint)).toEqual(["lockNew", "lockOverdue", "watch"]);
  });
});

describe("overlay", () => {
  const base = { mint: "M", priceUsd: 1, mcapUsd: 100, gainPct: 10, peakGainPct: 200, drawdownPct: 5, peakMcapUsd: 300, priceAt: 1, lock: { gainPct: 5, peakGainPct: 150 } } as unknown as TokenRow;
  it("never lowers a peak and swaps in fresher values", () => {
    const live = new Map([["M", { m: "M", p: 2, c: 150, at: 99, g: 20, pg: 100, pk: 250, pt: null, dd: 40, lk: { g: 7, pg: 120, pk: 200, pt: null, dd: 10 } }]]);
    const [r] = overlayRows([base], live);
    expect(r!.priceUsd).toBe(2);
    expect(r!.mcapUsd).toBe(150);
    expect(r!.peakGainPct).toBe(200);
    expect(r!.peakMcapUsd).toBe(300);
    expect(r!.lock!.gainPct).toBe(7);
    expect(r!.lock!.peakGainPct).toBe(150);
    expect(r!.priceAt).toBe(99);
  });
});
