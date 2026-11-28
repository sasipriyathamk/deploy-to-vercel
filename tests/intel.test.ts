import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { reviveCandidates } from "@/lib/db/repo";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { asRows } from "@/lib/db/rows";
import { refreshMultiIntel, removeFakeMultiIntel, runMultiIntelStep } from "@/lib/multi-intel";
import { captureIntelEntries, refreshIntelLive } from "@/lib/intel/capture";
import { cardFromRow, liveFromCards, loadIntelCards, loadIntelDetail } from "@/lib/intel/load";
import { gainPct, intelStats, istMidnightMs, median, peakGainPct, statBlock } from "@/lib/intel/stats";
import { ago, istStamp, mc, pct } from "@/lib/intel/format";
import type { IntelCard } from "@/lib/intel/types";

const card = (o: Partial<IntelCard>): IntelCard => ({
  m: "M", s: "S", n: null, img: null, at: 0, n0: 2, n1: 2, e: 10_000, c: 10_000, pk: null, pt: null, lq: 5_000, cf: 80, ob: null, d: false, ap: false, lk: false, ...o,
});

describe("Keel Intel stats", () => {
  it("gain and peak math; dead is a total loss; no entry MC means no figure", () => {
    expect(gainPct(10_000, 15_000, false)).toBeCloseTo(50);
    expect(gainPct(10_000, 4_000, false)).toBeCloseTo(-60);
    expect(gainPct(10_000, 30_000, true)).toBe(-100);
    expect(gainPct(10_000, null, true)).toBe(-100);
    expect(gainPct(10_000, null, false)).toBeNull();
    expect(gainPct(null, 5, false)).toBeNull();
    expect(gainPct(0, 5, false)).toBeNull();
    expect(peakGainPct(10_000, 30_000, 12_000)).toBeCloseTo(200);
    expect(peakGainPct(10_000, null, 4_000)).toBe(0);
    expect(peakGainPct(10_000, 8_000, 12_000)).toBeCloseTo(20);
  });
  it("median handles odd, even and empty", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("win rate: above entry wins, flat and below lose, dead loses; unscored are excluded", () => {
    const b = statBlock([
      card({ m: "a", c: 20_000, pk: 30_000 }),
      card({ m: "b", c: 10_000 }),
      card({ m: "c", c: 5_000, pk: 25_000 }),
      card({ m: "d", c: null, d: true }),
      card({ m: "e", e: null, c: 9 }),
    ]);
    expect(b.total).toBe(5);
    expect(b.scored).toBe(4);
    expect(b.wins).toBe(1);
    expect(b.winRate).toBe(25);
    expect(b.dead).toBe(1);
    expect(b.hit2x).toBe(2);
    expect(b.avgGain).toBeCloseTo((100 + 0 - 50 - 100) / 4);
    expect(b.medGain).toBeCloseTo(-25);
    expect(b.avgPeak).toBeCloseTo((200 + 0 + 150 + 0) / 4);
    expect(b.medPeak).toBeCloseTo(75);
  });
  it("empty set has null rates, not NaN or 0%", () => {
    const b = statBlock([]);
    expect(b).toMatchObject({ total: 0, scored: 0, winRate: null, avgGain: null, medGain: null, avgPeak: null, medPeak: null, hit2x: 0 });
  });
  it("All / 24h / Today windows (Today = since IST midnight)", () => {
    const now = Date.parse("2026-11-29T10:00:00Z"); // 15:30 IST on the 29th
    expect(istMidnightMs(now)).toBe(Date.parse("2026-11-28T18:30:00Z"));
    const s = intelStats([
      card({ m: "t", at: now - 3_600_000 }),
      card({ m: "y", at: Date.parse("2026-11-28T17:00:00Z") }),
      card({ m: "o", at: now - 3 * 86_400_000 }),
    ], now);
    expect([s.all.total, s.h24.total, s.today.total]).toEqual([3, 2, 1]);
  });
  it("formats", () => {
    expect(mc(42_300)).toBe("$42.3K"); expect(mc(1_234_000)).toBe("$1.23M"); expect(mc(850)).toBe("$850"); expect(mc(null)).toBe("—");
    expect(pct(44.44)).toBe("+44.4%"); expect(pct(-12)).toBe("-12.0%"); expect(pct(250.4)).toBe("+250%");
    expect(ago(0, 125 * 60_000)).toBe("2h 5m");
    expect(istStamp(Date.parse("2026-11-28T10:53:33Z"))).toBe("28 Nov · 4:23 PM");
  });
});

const W = (n: number) => `Wal${n}`.padEnd(44, "x");
const A = "AAAA1111111111111111111111111111111111111pump";
const B = "BBBB1111111111111111111111111111111111111pump";
const D = "DDDD1111111111111111111111111111111111111pump";
const OLD = "OLDD1111111111111111111111111111111111111pump";
const FAKE = "FAKE1111111111111111111111111111111111111pump";
const PUMPP = "{6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P,TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA}";
const PLAIN = "{TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA,11111111111111111111111111111111}";
const min = (m: number) => new Date(Date.now() + m * 60_000);

describe("Keel Intel capture", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  let n = 0;
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const prices: Record<string, { price: string; mcap: number; liq: number }> = {};
  const pair = (mint: string) => ({
    dexId: "pumpswap", pairAddress: `POOL_${mint.slice(0, 6)}`, baseToken: { address: mint, symbol: "T", name: "T" }, quoteToken: { address: "So111", symbol: "SOL" },
    priceUsd: prices[mint]!.price, marketCap: prices[mint]!.mcap, fdv: prices[mint]!.mcap, liquidity: { usd: prices[mint]!.liq },
    volume: { m5: 1, h1: 2, h24: 3 }, txns: { m5: { buys: 1, sells: 1 }, h1: { buys: 2, sells: 2 } },
  });
  let candles: Record<string, number[][]> = {};
  async function fakeFetch(input: string | URL | Request): Promise<Response> {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("api.dexscreener.com/tokens/v1/solana/")) return json(url.split("/").pop()!.split(",").filter((m) => prices[m]).map(pair));
    const m = url.match(/pools\/POOL_([^/]+)\/ohlcv/);
    if (m) {
      const key = Object.keys(candles).find((k) => k.startsWith(m[1]!))!;
      return json({ data: { attributes: { ohlcv_list: [...candles[key]!].reverse() } } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }
  const buy = async (wallet: string, mint: string, at: Date, programs = PUMPP, sol = -0.5, side = "buy") => {
    n += 1;
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs, sol_delta, token_delta)
      VALUES (${`sig${n}`}, ${wallet}, ${mint}, ${side}, false, ${at}, ${at}, ${programs}::text[], ${sol}, 1000)`);
  };
  const hist = async (mint: string, at: Date, conf: number, mcap: number, extra: { liq?: number; smart?: number } = {}) => {
    await db.execute(sql`INSERT INTO token_score_history (mint, observed_at, source, confidence, safety, momentum, flow, price_usd, mcap_usd, liq_usd, smart_degen_count, renowned_count, change_1h, metrics)
      VALUES (${mint}, ${at}, 'info', ${conf}, 70, 40, 50, ${mcap / 1e9}, ${mcap}, ${extra.liq ?? 9000}, ${extra.smart ?? 7}, 2, 12.5, ${JSON.stringify({ buys1h: 30, sells1h: 20, volume1h: 5000 })}::jsonb)`);
  };
  const entry = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM intel_entries WHERE mint = ${mint}`))[0];

  beforeAll(async () => {
    delete process.env.HELIUS_API_KEY;
    delete process.env.NTFY_TOPIC;
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
    for (const m of [A, B, D, OLD, FAKE]) {
      await db.execute(sql`INSERT INTO tokens (mint, symbol, name, status, score, confidence, last_mcap_usd, last_liq_usd, price_at, last_checked_at)
        VALUES (${m}, ${m.slice(0, 4)}, ${`Name ${m.slice(0, 4)}`}, 'watching', 50, 70, 99999, 9000, now(), now())`);
    }
  }, 60_000);
  afterAll(async () => { vi.unstubAllGlobals(); await client.close(); });

  it("empty state: no Multi Intel, no cards, no stats noise", async () => {
    expect(await loadIntelCards(db)).toEqual([]);
    expect(await captureIntelEntries(db)).toEqual({ entries: 0, events: 0 });
    expect(await refreshIntelLive(db, { maxOhlcv: 0 })).toMatchObject({ priced: 0 });
  });

  it("freezes the entry at the 2nd wallet's real buy: score, sub-scores, MC from the sample at that moment", async () => {
    await buy(W(1), A, min(-12));
    await buy(W(2), A, min(-6));
    await buy(W(3), FAKE, min(-9), PLAIN, 0, "transfer_in");
    await buy(W(4), FAKE, min(-8), PLAIN, 0, "transfer_in");
    await hist(A, min(-7), 88, 42_000);
    await hist(A, min(-1), 61, 90_000);
    await refreshMultiIntel(db);
    const out = await captureIntelEntries(db);
    expect(out.entries).toBe(1);
    const e = (await entry(A))!;
    expect(Number(e.entry_mcap_usd)).toBe(42_000);
    expect(e.source).toBe("live");
    expect(e.approx).toBe(false);
    const snap = e.snapshot as Record<string, unknown>;
    expect(snap).toMatchObject({ conf: 88, safety: 70, momentum: 40, flow: 50, liq: 9000, buys1h: 30, sells1h: 20, smart: 7, kol: 2, src: "score_history" });
    expect(e.entry_count).toBe(2);
    expect(await entry(FAKE)).toBeUndefined();
  });

  it("entry never changes: later samples and a re-run leave it untouched, and no source file updates intel_entries", async () => {
    await hist(A, min(0), 95, 500_000);
    const dup = await captureIntelEntries(db);
    expect(dup.entries).toBe(0);
    const e = (await entry(A))!;
    expect(Number(e.entry_mcap_usd)).toBe(42_000);
    expect((e.snapshot as Record<string, unknown>).conf).toBe(88);
    const files = execSync("grep -rIl --include=*.ts --include=*.tsx -E 'UPDATE\\s+intel_entries|intel_entries\\s+SET' src db || true", { encoding: "utf8" }).trim();
    expect(files).toBe("");
  });

  it("count increases become events; the entry stays at 2 and nothing is recorded twice", async () => {
    await buy(W(3), A, min(-1));
    await refreshMultiIntel(db);
    const out = await captureIntelEntries(db);
    expect(out.events).toBeGreaterThanOrEqual(1);
    const ev = asRows<Record<string, unknown>>(await db.execute(sql`SELECT count, mcap_usd, label FROM intel_events WHERE mint = ${A} ORDER BY count`));
    expect(ev.map((e) => e.count)).toEqual([2, 3]);
    expect(Number(ev[1]!.mcap_usd)).toBe(90_000);
    expect(ev[1]!.label).toBe("Wallet 3");
    expect((await entry(A))!.entry_count).toBe(2);
    expect(Number((await entry(A))!.entry_mcap_usd)).toBe(42_000);
    expect((await captureIntelEntries(db)).events).toBe(0);
    const card = (await loadIntelCards(db)).find((c) => c.m === A)!;
    expect(card).toMatchObject({ n0: 2, n1: 3, e: 42_000, cf: 88 });
  });

  it("backfill of an old entry is labelled approximate with a reason, and uses the nearest sample", async () => {
    await buy(W(1), OLD, new Date(Date.now() - 5 * 3_600_000));
    await buy(W(2), OLD, new Date(Date.now() - 5 * 3_600_000 + 60_000));
    await hist(OLD, new Date(Date.now() - 5 * 3_600_000 + 3 * 60_000), 77, 30_000);
    await refreshMultiIntel(db);
    await captureIntelEntries(db);
    const e = (await entry(OLD))!;
    expect(e.source).toBe("backfill");
    expect(e.approx).toBe(true);
    expect(String(e.approx_note)).toMatch(/reconstructed from the stored sample/);
    expect(Number(e.entry_mcap_usd)).toBe(30_000);
  });

  it("a sparse score is taken from the nearest GMGN sample within 3h and the entry says so", async () => {
    const S = "SSSS1111111111111111111111111111111111111pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at) VALUES (${S}, 'SSSS', 'watching', 50, 70, 12000, now())`);
    await buy(W(1), S, min(-4)); await buy(W(2), S, min(-3));
    await hist(S, min(-100), 66, 9_000);
    await db.execute(sql`INSERT INTO token_checks (mint, checked_at, stage, payload, passed, flags) VALUES (${S}, ${min(-3)}, 'gain_refresh', ${JSON.stringify({ snap: { mcapUsd: 13_000, priceUsd: 0.000013, liqUsd: 4000, buysH1: 5, sellsH1: 4 } })}::jsonb, true, '[]'::jsonb)`);
    await refreshMultiIntel(db);
    await captureIntelEntries(db);
    const e = (await entry(S))!;
    const snap = e.snapshot as Record<string, unknown>;
    expect(snap).toMatchObject({ conf: 66, src: "checks" });
    expect(Number(e.entry_mcap_usd)).toBe(13_000);
    expect(e.approx).toBe(true);
    expect(String(e.approx_note)).toMatch(/Conf score is from \d+ min before entry/);
  });

  it("no stored sample near entry falls back to current values and says so", async () => {
    await buy(W(1), B, min(-4));
    await buy(W(2), B, min(-3));
    await refreshMultiIntel(db);
    await captureIntelEntries(db);
    const e = (await entry(B))!;
    expect((e.snapshot as Record<string, unknown>).src).toBe("current");
    expect(e.approx).toBe(true);
    expect(String(e.approx_note)).toMatch(/no stored sample/);
    expect(Number(e.entry_mcap_usd)).toBe(99_999);
  });

  it("live refresh: current MC moves, peak only ever rises, candle highs set the peak", async () => {
    await buy(W(1), D, min(-30));
    await buy(W(2), D, min(-25));
    await hist(D, min(-25), 80, 20_000);
    await refreshMultiIntel(db);
    await captureIntelEntries(db);
    prices[A] = { price: "0.00006", mcap: 60_000, liq: 9000 };
    prices[B] = { price: "0.0001", mcap: 100_000, liq: 9000 };
    prices[D] = { price: "0.00001", mcap: 10_000, liq: 300 }; // drained
    prices[OLD] = { price: "0.00002", mcap: 20_000, liq: 9000 };
    const run = await refreshIntelLive(db, { maxOhlcv: 0, nowMs: Date.now() });
    expect(run.priced).toBe(4);
    const peak = async (m: string) => asRows<{ p: number }>(await db.execute(sql`SELECT peak_mcap_usd AS p FROM intel_live WHERE mint = ${m}`))[0]!.p;
    expect(await peak(A)).toBe(60_000);
    prices[A] = { price: "0.00005", mcap: 50_000, liq: 9000 };
    await refreshIntelLive(db, { maxOhlcv: 0, nowMs: Date.now() + 60_000 }); // +60s: the 20s price cache is stale
    expect(await peak(A)).toBe(60_000); // peak is monotonic
    const cardA = (await loadIntelCards(db)).find((c) => c.m === A)!;
    expect(cardA.c).toBe(50_000);
    expect(cardA.pk).toBe(60_000);
    // candle read: a 1m candle high of 0.00012 -> 120k MC (pump supply 1B)
    const t = Math.floor((Date.now() - 2 * 60_000) / 60_000) * 60;
    candles = { [A]: [[t, 0.00005, 0.00012, 0.00005, 0.00006, 10]] };
    const withCandles = await refreshIntelLive(db, { maxOhlcv: 3, nowMs: Date.now() + 120_000, deadline: Date.now() + 30_000 });
    expect(withCandles.candles).toBeGreaterThan(0);
    expect(await peak(A)).toBeCloseTo(120_000, 0);
  });

  it("dead tokens (drained pool) are a loss everywhere; entry stays frozen", async () => {
    const cards = await loadIntelCards(db);
    const d = cards.find((c) => c.m === D)!;
    expect(d.d).toBe(true);
    expect(d.e).toBe(20_000);
    const stats = statBlock(cards);
    expect(stats.dead).toBeGreaterThanOrEqual(1);
    expect(gainPct(d.e, d.c, d.d)).toBe(-100);
    const live = liveFromCards(cards).find((r) => r.m === D)!;
    expect(live).toMatchObject({ d: true });
    expect(Object.keys(live).sort()).toEqual(["c", "d", "lq", "m", "n1", "ob", "pk", "pt"]);
  });

  it("detail: wallets with first real buy + tx, timeline, lock status", async () => {
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd) VALUES (${A}, 'AAAA', now(), 88, 42000)`);
    const d = (await loadIntelDetail(db, A))!;
    expect(d.wallets.map((w) => w.label)).toEqual(["Wallet 1", "Wallet 2", "Wallet 3"]);
    expect(d.wallets.every((w) => w.sig && w.at)).toBe(true);
    expect(d.events.map((e) => e.count)).toEqual([2, 3]);
    expect(d.lock).not.toBeNull();
    expect(d.entryMcap).toBe(42_000);
    expect(await loadIntelDetail(db, FAKE)).toBeNull();
    const card = (await loadIntelCards(db)).find((c) => c.m === A)!;
    expect(card.lk).toBe(true);
  });

  it("a token that drops out of Multi Intel leaves the board but keeps its frozen entry; it returns with the same entry", async () => {
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const cards = await loadIntelCards(db);
    expect(cards.find((c) => c.m === B)).toBeUndefined(); // B had wallets 1+2 only
    expect(await loadIntelDetail(db, B)).toBeNull();
    expect(await entry(B)).toBeDefined();
    await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const back = (await loadIntelCards(db)).find((c) => c.m === B)!;
    expect(back.e).toBe(99_999);
    expect((await entry(B))!.source).toBe("live");
  });

  it("runMultiIntelStep freezes the entry before alerting, and sends nothing without a topic", async () => {
    const C = "CCCC1111111111111111111111111111111111111pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_checked_at) VALUES (${C}, 'CCCC', 'watching', 50, 70, 15000, now())`);
    await buy(W(1), C, min(-2)); await buy(W(4), C, min(-1));
    await hist(C, min(-1), 83, 15_000);
    const step = await runMultiIntelStep(db);
    expect(step).not.toBeNull();
    expect(Number((await entry(C))!.entry_mcap_usd)).toBe(15_000);
    const sent = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM keel_notifications WHERE kind NOT LIKE 'multi:%'`));
    expect(sent[0]!.n).toBe(0);
  });

  it("removeFakeMultiIntel also deletes the Keel Intel trace of a fake token", async () => {
    await db.execute(sql`INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at) VALUES (${FAKE}, 2, '[]'::jsonb, now())`);
    await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, snapshot) VALUES (${FAKE}, now(), '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO intel_events (mint, count, at) VALUES (${FAKE}, 2, now())`);
    await db.execute(sql`INSERT INTO intel_live (mint, price_usd) VALUES (${FAKE}, 1)`);
    const out = await removeFakeMultiIntel(db, "test");
    expect(out.removed).toContain(FAKE);
    for (const t of ["intel_entries", "intel_events", "intel_live"]) {
      expect(asRows(await db.execute(sql.raw(`SELECT 1 FROM ${t} WHERE mint = '${FAKE}'`)))).toHaveLength(0);
    }
  });

  it("cardFromRow prefers the newer price source and treats a missing price as dead", () => {
    const base = { mint: "X", entry_at: new Date(1000), entry_count: 2, wallet_count: 2, entry_mcap_usd: 10, approx: false };
    const live = cardFromRow({ ...base, live_mcap: 50, live_liq: 9000, live_at: new Date(5000), tok_mcap: 20, tok_liq: 9000, tok_at: new Date(2000) });
    expect(live.c).toBe(50);
    const tok = cardFromRow({ ...base, live_mcap: 50, live_at: new Date(1500), tok_mcap: 20, tok_liq: 9000, tok_at: new Date(2000) });
    expect(tok.c).toBe(20);
    expect(cardFromRow({ ...base }).d).toBe(true);
  });
});

describe("migration 0032 cleanup", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  afterAll(async () => { await client.close(); });
  it("archives transfer-only tokens with no lock, keeps locked and real-buy tokens, never deletes", async () => {
    await applyMigrations(db);
    const T = (c: string) => `${c}`.repeat(40).slice(0, 40) + "pump";
    const [only, locked, real, mi] = [T("a"), T("b"), T("c"), T("d")];
    for (const m of [only, locked, real, mi]) await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score) VALUES (${m}, ${m.slice(0, 3)}, 'watching', 50)`);
    const ev = async (mint: string, side: string, i: number) => db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs) VALUES (${`s${mint.slice(0, 2)}${i}`}, 'WW', ${mint}, ${side}, false, now(), now(), '{}'::text[])`);
    await ev(only, "transfer_in", 1);
    await ev(locked, "transfer_in", 1);
    await ev(real, "transfer_in", 1); await ev(real, "buy", 2);
    await ev(mi, "transfer_in", 1);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd) VALUES (${locked}, 'bbb', now(), 80, 1000)`);
    await db.execute(sql`INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at) VALUES (${mi}, 2, '[]'::jsonb, now())`);
    const stmts = readFileSync("db/migrations/0032_keel_intel.sql", "utf8").split(";").map((s) => s.trim()).filter((s) => /^(--[^\n]*\n)*\s*UPDATE tokens/.test(s));
    expect(stmts).toHaveLength(2);
    for (const s of stmts) await db.execute(sql.raw(s));
    const st = async (m: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT status, archive_reason, transfer_discovered AS td FROM tokens WHERE mint = ${m}`))[0]!;
    expect(await st(only)).toMatchObject({ status: "archived", archive_reason: "transfer_only", td: true });
    expect(await st(locked)).toMatchObject({ status: "watching", td: true });
    expect(await st(real)).toMatchObject({ status: "watching", td: false });
    expect(await st(mi)).toMatchObject({ status: "watching", td: true });
    expect(asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens`))[0]!.n).toBe(4);
  });
  it("market volume does not revive a transfer-only archive; a real buy makes it eligible again", async () => {
    const X = "X".repeat(40) + "pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, archive_reason, archived_at, transfer_discovered) VALUES (${X}, 'XXX', 'archived', 50, 'transfer_only', now(), true)`);
    expect(await reviveCandidates(db, 50)).not.toContain(X);
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, err, block_time, ingested_at, programs) VALUES ('sx1', 'WW', ${X}, 'buy', false, now(), now(), '{}'::text[])`);
    expect(await reviveCandidates(db, 50)).toContain(X);
    const normal = "Y".repeat(40) + "pump";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, archive_reason, archived_at) VALUES (${normal}, 'YYY', 'archived', 50, 'stale', now())`);
    expect(await reviveCandidates(db, 50)).toContain(normal);
  });
});
