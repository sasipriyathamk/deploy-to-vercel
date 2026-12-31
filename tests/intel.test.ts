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
import { flushMultiIntelAlerts, refreshMultiIntel, removeFakeMultiIntel, runMultiIntelStep } from "@/lib/multi-intel";
import { gateVerdict, isWatchConf } from "@/lib/intel/gate";
import { captureIntelEntries, refreshIntelLive } from "@/lib/intel/capture";
import { cardFromRow, liveFromCards, loadIntelCards, loadIntelDetail, loadIntelPending } from "@/lib/intel/load";
import { filterIntelRows, matchesIntelFilter } from "@/lib/intel/list-filter";
import { gainPct, intelStats, istMidnightMs, median, peakGainPct, statBlock, winRateOutcome } from "@/lib/intel/stats";
import { ago, istStamp, mc, pct } from "@/lib/intel/format";
import type { IntelCard } from "@/lib/intel/types";

const card = (o: Partial<IntelCard>): IntelCard => ({
  m: "M", s: "S", n: null, img: null, at: 0, n0: 2, n1: 2, e: 10_000, c: 10_000, pk: null, pt: null, lq: 5_000, cf: 80, ob: null, d: false, ap: false, lk: false, lc: null, ta: null, so: "multi", lo: false, ...o,
});


describe("Keel Intel list filter", () => {
  it("2+/3+/4+ keep only multi-wallet rows at that floor; Keel shows lock-path rows", () => {
    const lock = card({ m: "geeg", so: "lock", n1: 0, lo: false });
    const lockHi = card({ m: "big", so: "lock", n1: 0, lo: true, e: 700_000 });
    const two = card({ m: "LEAN", so: "multi", n1: 2, lo: false });
    const three = card({ m: "tri", so: "multi", n1: 3, lo: false });
    const all = [lock, lockHi, two, three];
    expect(filterIntelRows(all, 2, false).map((c) => c.m)).toEqual(["LEAN", "tri"]);
    expect(filterIntelRows(all, 3, false).map((c) => c.m)).toEqual(["tri"]);
    expect(filterIntelRows(all, 4, false)).toEqual([]);
    expect(filterIntelRows(all, "keel", false).map((c) => c.m)).toEqual(["geeg"]);
    expect(filterIntelRows(all, "keel", true).map((c) => c.m)).toEqual(["big"]);
    expect(matchesIntelFilter(lock, 2)).toBe(false);
    expect(matchesIntelFilter(lock, "keel")).toBe(true);
    expect(matchesIntelFilter(two, "keel")).toBe(false);
  });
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
  it("win rate: 2x is a sticky win, still-watched non-2x are pending, dead without 2x loses; unscored are excluded", () => {
    const b = statBlock([
      card({ m: "a", c: 20_000, pk: 30_000 }),
      card({ m: "b", c: 10_000 }),
      card({ m: "c", c: 5_000, pk: 25_000 }),
      card({ m: "d", c: null, d: true }),
      card({ m: "e", e: null, c: 9 }),
    ]);
    expect(b.total).toBe(5);
    expect(b.scored).toBe(3); // a and c are wins; d is a loss; b is still watched (pending); e has no entry
    expect(b.wins).toBe(2);
    expect(b.winRate).toBeCloseTo(66.667, 2);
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
  it("sticky 2x: dump, 1.9x, pre-entry ATH, rug after 2x, missing data", () => {
    // Hit 2x then now -18.8% (Nelson-like) or even -80%: still a win.
    expect(winRateOutcome({ entry: 10_000, peak: 352_600, current: 8_120, stopped: false })).toBe("win");
    expect(winRateOutcome({ entry: 10_000, peak: 30_000, current: 2_000, stopped: false })).toBe("win");
    // 1.9x then dump, still watching but above -85%: pending. Dead without 2x: loss.
    expect(winRateOutcome({ entry: 10_000, peak: 19_000, current: 3_000, stopped: false })).toBe("pending");
    expect(winRateOutcome({ entry: 10_000, peak: 19_000, current: 3_000, stopped: true })).toBe("loss");
    // Still watched, never hit 2x, now at or below -85% vs entry: loss. Just above stays pending.
    expect(winRateOutcome({ entry: 10_000, peak: 12_000, current: 1_500, stopped: false })).toBe("loss");
    expect(winRateOutcome({ entry: 10_000, peak: 12_000, current: 1_501, stopped: false })).toBe("pending");
    // Later 2x after a -85% print flips to a sticky win.
    expect(winRateOutcome({ entry: 10_000, peak: 20_000, current: 1_000, stopped: false })).toBe("win");
    // Pre-entry ATH must not count: only the after-entry peak is passed in.
    expect(winRateOutcome({ entry: 10_000, peak: 12_000, current: 11_000, stopped: false })).toBe("pending");
    // Rug after 2x stays a win; rug before 2x is a loss.
    expect(winRateOutcome({ entry: 10_000, peak: 25_000, current: null, stopped: true })).toBe("win");
    expect(winRateOutcome({ entry: 10_000, peak: 12_000, current: null, stopped: true })).toBe("loss");
    // Missing data: no entry is unscored; still watching with no current is pending; dead with no figures is a loss.
    expect(winRateOutcome({ entry: null, peak: 20_000, current: 20_000, stopped: false })).toBe("unscored");
    expect(winRateOutcome({ entry: 10_000, peak: null, current: null, stopped: false })).toBe("pending");
    expect(winRateOutcome({ entry: 10_000, peak: null, current: null, stopped: true })).toBe("loss");
    const nelson = statBlock([card({ m: "nelson", e: 10_000, c: 8_120, pk: 352_600 })]);
    expect(nelson).toMatchObject({ scored: 1, wins: 1, hit2x: 1 });
    expect(nelson.winRate).toBe(100);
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
const OLD = "QLDD1111111111111111111111111111111111111pump";
const FAKE = "FAKE1111111111111111111111111111111111111pump";
const PUMPP = "{6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P,TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA}";
const PLAIN = "{TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA,11111111111111111111111111111111}";
const min = (m: number) => new Date(Date.now() + m * 60_000);

describe("Keel Intel gate (pure)", () => {
  it("needs 2+ wallets, conf >= 80 and fresh MC >= $11K; missing data waits", () => {
    expect(gateVerdict(80, 11_000).pass).toBe(true);
    expect(gateVerdict(79.9, 50_000).why).toEqual(["conf 79.9 < 80"]);
    expect(gateVerdict(75, 50_000).pass).toBe(false);
    expect(isWatchConf(70)).toBe(true); expect(isWatchConf(79.9)).toBe(true);
    expect(isWatchConf(69.9)).toBe(false); expect(isWatchConf(80)).toBe(false); expect(isWatchConf(null)).toBe(false);
    expect(gateVerdict(90, 10_999).why).toEqual(["MC $10,999 < $11,000"]);
    expect(gateVerdict(null, 20_000).why).toEqual(["no Keel conf yet"]);
    expect(gateVerdict(80, null).why).toEqual(["no fresh MC"]);
    expect(gateVerdict(60, 5_000).why).toHaveLength(2);
    expect(gateVerdict(80, 20_000, 1).pass).toBe(false);
  });
});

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
  const posts: { title: string; body: string }[] = [];
  async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("ntfy.sh")) { posts.push({ title: String((init?.headers as Record<string, string> | undefined)?.Title ?? (init?.headers as Record<string, string> | undefined)?.title ?? ""), body: String(init?.body ?? "") }); return json({ ok: true }); }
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
  const sourceReceipt=async(mint:string)=>db.execute(sql`UPDATE tokens SET mcap_at=price_at,market_receipt=jsonb_build_object(
    'v',1,'mint',mint,'baseMint',mint,'pool','fixture-pool','scope','pool','source','dexscreener',
    'observedAt',floor(extract(epoch from price_at)*1000)::bigint,'receivedAt',floor(extract(epoch from price_at)*1000)::bigint,
    'clockKind','provider_received','status','valid','capOrigin','dexscreener.marketCap','fields',jsonb_build_object(
      'price',last_price_usd,'mc',last_mcap_usd,'liq',last_liq_usd,'volH1',last_vol_h1,'changeH1',last_price_change_h1))
    WHERE mint=${mint}`);
  /** A token row with Keel conf and a market cap observed `ageMin` minutes ago (fresh = within 5 min). */
  const tok = async (mint: string, conf: number | null, mcap: number, ageMin = 0) => {
    await db.execute(sql`INSERT INTO tokens (mint, symbol, name, status, score, confidence, last_mcap_usd, last_liq_usd, price_at, last_checked_at)
      VALUES (${mint}, ${mint.slice(0, 4)}, ${`Name ${mint.slice(0, 4)}`}, 'watching', 50, ${conf}, ${mcap}, 9000, ${min(-ageMin)}, ${min(-ageMin)})`);
    await sourceReceipt(mint);
  };
  const setTok = async (mint: string, conf: number, mcap: number, ageMin = 0) => {
    await db.execute(sql`UPDATE tokens SET confidence = ${conf}, last_mcap_usd = ${mcap}, price_at = ${min(-ageMin)}, last_checked_at = ${min(-ageMin)} WHERE mint = ${mint}`);
    await sourceReceipt(mint);
  };
  const entry = async (mint: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM intel_entries WHERE mint = ${mint}`))[0];
  const live = (o: Record<string, unknown> = {}) => ({ gateFromMs: 0, ...o });
  const cap = async (o: Record<string, unknown> = {}) => { await refreshMultiIntel(db); return captureIntelEntries(db, live(o)); };
  const newTok = (c: string) => `${c}`.repeat(4) + "1".repeat(36) + "pump";
  const A = newTok("A"); const B = newTok("B"); const D = newTok("D"); const FAKE = newTok("F");
  const LC = newTok("L"); const LM = newTok("M"); const ST = newTok("S"); const T3 = newTok("T"); const OLD = newTok("V"); const OLD2 = newTok("P");
  const P1 = newTok("Q"); const P2 = newTok("R"); const P3 = newTok("U");

  beforeAll(async () => {
    delete process.env.HELIUS_API_KEY;
    delete process.env.NTFY_TOPIC;
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    await applyMigrations(db);
    for (const i of [1, 2, 3, 4]) await db.execute(sql`INSERT INTO wallets (address, label) VALUES (${W(i)}, ${`Wallet ${i}`})`);
  }, 60_000);
  afterAll(async () => { vi.unstubAllGlobals(); delete process.env.NTFY_TOPIC; await client.close(); });

  it("empty state: no Multi Intel, no cards, nothing pending", async () => {
    expect(await loadIntelCards(db)).toEqual([]);
    expect(await loadIntelPending(db)).toEqual([]);
    expect(await captureIntelEntries(db, live())).toEqual({ entries: 0, events: 0, pending: 0 });
    expect(await refreshIntelLive(db, { maxOhlcv: 0 })).toMatchObject({ priced: 0 });
  });

  it("a token that passes the gate is frozen at that moment: gate conf and fresh MC, sub-scores from the nearest sample", async () => {
    await tok(A, 88, 42_000);
    await buy(W(1), A, min(-12)); await buy(W(2), A, min(-6));
    await tok(FAKE, 95, 50_000);
    await buy(W(3), FAKE, min(-9), PLAIN, 0, "transfer_in"); await buy(W(4), FAKE, min(-8), PLAIN, 0, "transfer_in");
    await hist(A, min(-1), 88, 42_000);
    const out = await cap();
    expect(out.entries).toBe(1);
    const e = (await entry(A))!;
    expect(Number(e.entry_mcap_usd)).toBe(42_000);
    expect(Math.abs(new Date(e.entry_at as string).getTime() - Date.now())).toBeLessThan(10_000); // the gate moment, not the 2nd buy
    expect(e.source).toBe("live");
    expect(e.approx).toBe(false);
    expect(e.entry_count).toBe(2);
    expect(e.snapshot as Record<string, unknown>).toMatchObject({ conf: 88, safety: 70, momentum: 40, flow: 50, liq: 9000, buys1h: 30, sells1h: 20, smart: 7, kol: 2 });
    expect(await entry(FAKE)).toBeUndefined(); // transfers never count
  });

  it("fails conf: waits (pending with the reason); the first tick both pass is the entry", async () => {
    await tok(LC, 60, 30_000);
    await buy(W(1), LC, min(-20)); await buy(W(2), LC, min(-19));
    expect((await cap()).entries).toBe(0);
    expect(await entry(LC)).toBeUndefined();
    const pend = (await loadIntelPending(db)).find((p) => p.m === LC)!;
    expect(pend.why).toMatch(/conf 60 < 80/);
    expect(await loadIntelCards(db).then((c) => c.find((x) => x.m === LC))).toBeUndefined();
    await setTok(LC, 80, 31_000);
    expect((await cap()).entries).toBe(1);
    const e = (await entry(LC))!;
    expect(Number(e.entry_mcap_usd)).toBe(31_000);
    expect((e.snapshot as Record<string, unknown>).conf).toBe(80);
    expect((await loadIntelPending(db)).find((p) => p.m === LC)).toBeUndefined();
  });

  it("fails the $11K minimum: waits; passes at exactly $11K", async () => {
    await tok(LM, 90, 8_000);
    await buy(W(1), LM, min(-20)); await buy(W(2), LM, min(-19));
    await cap();
    expect(await entry(LM)).toBeUndefined();
    expect((await loadIntelPending(db)).find((p) => p.m === LM)!.why).toMatch(/MC \$8,000 < \$11,000/);
    await setTok(LM, 90, 10_999);
    await cap();
    expect(await entry(LM)).toBeUndefined();
    await setTok(LM, 90, 11_000);
    await cap();
    expect(Number((await entry(LM))!.entry_mcap_usd)).toBe(11_000);
  });

  it("stale MC (older than the lock's 5 minute window) waits even with conf 90 and MC 50K", async () => {
    await tok(ST, 90, 50_000, 20);
    await buy(W(1), ST, min(-30)); await buy(W(2), ST, min(-29));
    await cap();
    expect(await entry(ST)).toBeUndefined();
    expect((await loadIntelPending(db)).find((p) => p.m === ST)!.why).toMatch(/MC \$50\.0K stale \d+m/);
    await setTok(ST, 90, 50_000, 1);
    await cap();
    expect(await entry(ST)).toBeDefined();
  });

  it("reaching x3 while failing: the entry is at the count it had when the gate passed, earlier counts are timeline events", async () => {
    await tok(T3, 60, 40_000);
    await buy(W(1), T3, min(-30)); await buy(W(2), T3, min(-25)); await buy(W(3), T3, min(-5));
    await cap();
    expect(await entry(T3)).toBeUndefined();
    await setTok(T3, 80, 45_000);
    await cap();
    const e = (await entry(T3))!;
    expect(e.entry_count).toBe(3);
    const ev = asRows<{ count: number }>(await db.execute(sql`SELECT count FROM intel_events WHERE mint = ${T3} ORDER BY count`));
    expect(ev.map((x) => x.count)).toEqual([2, 3]);
  });

  it("entry never changes: conf drops, MC moves, a re-run, new samples, and no source file updates intel_entries", async () => {
    await hist(A, min(0), 95, 500_000);
    await setTok(A, 50, 900_000);
    expect((await cap()).entries).toBe(0);
    const e = (await entry(A))!;
    expect(Number(e.entry_mcap_usd)).toBe(42_000);
    expect((e.snapshot as Record<string, unknown>).conf).toBe(88);
    const files = execSync("grep -rIl --include=*.ts --include=*.tsx -E 'UPDATE\\s+intel_entries|intel_entries\\s+SET' src || true", { encoding: "utf8" }).trim();
    expect(files).toBe("");
  });

  it("count increases become events; the entry stays; nothing is recorded twice", async () => {
    await buy(W(3), A, min(-1));
    await setTok(A, 50, 60_000);
    const out = await cap();
    expect(out.events).toBeGreaterThanOrEqual(1);
    const ev = asRows<Record<string, unknown>>(await db.execute(sql`SELECT count, label FROM intel_events WHERE mint = ${A} ORDER BY count`));
    expect(ev.map((x) => x.count)).toEqual([2, 3]);
    expect(ev[1]!.label).toBe("Wallet 3");
    expect((await entry(A))!.entry_count).toBe(2);
    expect((await cap()).events).toBe(0);
    const card = (await loadIntelCards(db)).find((c) => c.m === A)!;
    expect(card).toMatchObject({ n0: 2, n1: 3, e: 42_000, cf: 88 });
  });

  it("legacy token (x2 before the gate): entry is the first stored sample with conf >= 80 and MC >= $11K, flagged approximate", async () => {
    await tok(OLD, 55, 6_000);
    const t0 = Date.now() - 5 * 3_600_000;
    await buy(W(1), OLD, new Date(t0)); await buy(W(2), OLD, new Date(t0 + 60_000));
    await hist(OLD, new Date(t0 + 10 * 60_000), 60, 20_000);   // conf too low
    await hist(OLD, new Date(t0 + 20 * 60_000), 75, 8_000);    // MC too low
    await hist(OLD, new Date(t0 + 30 * 60_000), 80, 15_000);   // first pass
    await hist(OLD, new Date(t0 + 40 * 60_000), 90, 60_000);
    await refreshMultiIntel(db);
    await captureIntelEntries(db, { gateFromMs: Date.now() + 1e9 });
    const e = (await entry(OLD))!;
    expect(e.source).toBe("backfill");
    expect(e.approx).toBe(true);
    expect(new Date(e.entry_at as string).getTime()).toBe(t0 + 30 * 60_000);
    expect(Number(e.entry_mcap_usd)).toBe(15_000);
    expect((e.snapshot as Record<string, unknown>).conf).toBe(80);
  });

  it("legacy token that never passed in history and fails now stays pending; one that passes now enters live", async () => {
    await tok(OLD2, 55, 30_000);
    const t0 = Date.now() - 4 * 3_600_000;
    await buy(W(1), OLD2, new Date(t0)); await buy(W(2), OLD2, new Date(t0 + 60_000));
    await hist(OLD2, new Date(t0 + 10 * 60_000), 60, 20_000);
    await refreshMultiIntel(db);
    await captureIntelEntries(db, { gateFromMs: Date.now() + 1e9 });
    expect(await entry(OLD2)).toBeUndefined();
    await setTok(OLD2, 80, 30_000);
    await captureIntelEntries(db, { gateFromMs: Date.now() + 1e9 });
    const e = (await entry(OLD2))!;
    expect(e.source).toBe("live");
    expect(Math.abs(new Date(e.entry_at as string).getTime() - Date.now())).toBeLessThan(10_000);
  });

  it("alerts follow the gate: one entry alert per token ever, then one upgrade per tier, upward only, regardless of conf", async () => {
    // Everything already Multi Intel was alerted under the old rule and is pre-marked: it must never re-alert.
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at)
      SELECT mint, 'multi:' || wallet_count, 'sent', 1, now(), now() FROM multi_intel ON CONFLICT DO NOTHING`);
    process.env.NTFY_TOPIC = "keel-test";
    const rowsOf = async (m: string) => asRows<{ tier: number; status: string; kind: string }>(await db.execute(sql`SELECT tier, status, kind FROM intel_alerts WHERE mint = ${m} ORDER BY tier`));
    const flush = () => flushMultiIntelAlerts(db, { fetcher: fakeFetch as typeof fetch });
    await tok(P1, 80, 20_000); await tok(P2, 60, 20_000); await tok(P3, 50, 20_000);
    for (const m of [P1, P2, P3]) { await buy(W(1), m, min(-9)); await buy(W(2), m, min(-8)); }
    // P3 was already alerted under the old rule: its x2 is marked sent. A later pass must not alert it again.
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at) VALUES (${P3}, 'multi:2', 'sent', 1, now(), now())`);
    await refreshMultiIntel(db);
    const before = posts.length;
    let r = await flush();
    expect(r.sent).toBe(1);
    expect((await rowsOf(P1)).map((x) => `${x.tier}:${x.status}`)).toEqual(["0:sent", "2:covered"]);   // entry sent, tier 2 reached at entry
    expect(await rowsOf(P2)).toEqual([]);
    expect(posts.length - before).toBe(1);
    // P2 reaches the gate later: alerts once, then never again.
    await setTok(P2, 80, 20_000);
    r = await flush();
    expect(r.sent).toBe(1);
    r = await flush();
    expect(r.sent).toBe(0);
    // P3 passes later but was already alerted (legacy multi:2): nothing.
    await setTok(P3, 90, 20_000);
    expect((await flush()).sent).toBe(0);
    // 3rd wallet on P1 while conf drops below 80: an upgrade (Very Good) still goes out, exactly once.
    await setTok(P1, 65, 20_000);
    await buy(W(3), P1, min(-1));
    await refreshMultiIntel(db);
    const b3 = posts.length;
    expect((await flush()).sent).toBe(1);
    expect((await flush()).sent).toBe(0);
    expect(posts.length - b3).toBe(1);
    expect(JSON.parse(posts[posts.length - 1]!.body).title).toContain("Keel Intel updated · Very Good");
    expect((await rowsOf(P1)).map((x) => `${x.tier}:${x.status}`)).toEqual(["0:sent", "2:covered", "3:sent"]);
    delete process.env.NTFY_TOPIC;
  });

  it("live refresh: observed MC peak is monotone; candle prices do not synthesize MC peak", async () => {
    await tok(B, 80, 99_999);
    await buy(W(1), B, min(-4)); await buy(W(2), B, min(-3));
    await tok(D, 80, 20_000);
    await buy(W(1), D, min(-30)); await buy(W(2), D, min(-25));
    await cap();
    expect(Number((await entry(B))!.entry_mcap_usd)).toBe(99_999);
    expect(Number((await entry(D))!.entry_mcap_usd)).toBe(20_000);
    prices[A] = { price: "0.00006", mcap: 60_000, liq: 9000 };
    prices[B] = { price: "0.0001", mcap: 100_000, liq: 9000 };
    prices[D] = { price: "0.00001", mcap: 10_000, liq: 300 }; // drained
    prices[OLD] = { price: "0.00002", mcap: 20_000, liq: 9000 };
    const run = await refreshIntelLive(db, { maxOhlcv: 0, nowMs: Date.now() });
    expect(run.priced).toBeGreaterThanOrEqual(4);
    const peak = async (m: string) => asRows<{ p: number }>(await db.execute(sql`SELECT peak_mcap_usd AS p FROM intel_live WHERE mint = ${m}`))[0]!.p;
    expect(await peak(A)).toBe(60_000);
    prices[A] = { price: "0.00005", mcap: 50_000, liq: 9000 };
    await refreshIntelLive(db, { maxOhlcv: 0, nowMs: Date.now() + 60_000 });
    expect(await peak(A)).toBe(60_000);
    const cardA = (await loadIntelCards(db)).find((c) => c.m === A)!;
    expect(cardA.c).toBe(50_000);
    expect(cardA.pk).toBe(60_000);
    const t = Math.floor(Date.now() / 60_000) * 60 + 60; // next minute start: always after the gate-moment entry
    await db.execute(sql`UPDATE intel_live SET next_candle_at = ${min(60)} WHERE mint <> ${A}`); // only A is due
    candles = { [A]: [[t, 0.00005, 0.00012, 0.00005, 0.00006, 10]] };
    const withCandles = await refreshIntelLive(db, { maxOhlcv: 30, nowMs: Date.now() + 120_000, deadline: Date.now() + 30_000 });
    expect(withCandles.candles).toBeGreaterThan(0);
    expect(await peak(A)).toBe(60_000); // candle price alone is not a true same-time MC receipt
  });

  it("dead tokens (drained pool) are a loss everywhere; entry stays frozen", async () => {
    const cards = await loadIntelCards(db);
    const d = cards.find((c) => c.m === D)!;
    expect(d.d).toBe(true);
    expect(d.e).toBe(20_000);
    expect(statBlock(cards).dead).toBeGreaterThanOrEqual(1);
    expect(gainPct(d.e, d.c, d.d)).toBe(-100);
    const lv = liveFromCards(cards).find((r) => r.m === D)!;
    expect(lv).toMatchObject({ d: true });
    expect(Object.keys(lv).sort()).toEqual(["c", "d", "lc", "lq", "m", "n1", "ob", "pk", "pt"]);
  });

  it("detail: frozen vs live conf, wallets with first real buy + tx, timeline, lock status", async () => {
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd) VALUES (${A}, 'AAAA', now(), 88, 42000)`);
    const d = (await loadIntelDetail(db, A))!;
    expect(d.wallets.map((w) => w.label)).toEqual(["Wallet 1", "Wallet 2", "Wallet 3"]);
    expect(d.wallets.every((w) => w.sig && w.at)).toBe(true);
    expect(d.events.map((e) => e.count)).toEqual([2, 3]);
    expect(d.lock).not.toBeNull();
    expect(d.entryMcap).toBe(42_000);
    expect(d.snapshot.conf).toBe(88);
    expect(d.live.conf).toBe(50); // live conf moves, the frozen one does not
    expect(await loadIntelDetail(db, FAKE)).toBeNull();
    expect((await loadIntelCards(db)).find((c) => c.m === A)!.lk).toBe(true);
  });

  it("a token that drops out of Multi Intel leaves the board but keeps its frozen entry; it returns with the same entry", async () => {
    await db.execute(sql`UPDATE wallets SET enabled = false WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    expect((await loadIntelCards(db)).find((c) => c.m === B)).toBeUndefined();
    expect(await loadIntelDetail(db, B)).toBeNull();
    expect(await entry(B)).toBeDefined();
    await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${W(2)}`);
    await refreshMultiIntel(db);
    const back = (await loadIntelCards(db)).find((c) => c.m === B)!;
    expect(back.e).toBe(99_999);
  });

  it("runMultiIntelStep: entry is frozen before the alert; with no topic nothing is sent", async () => {
    const C = newTok("C");
    await tok(C, 83, 15_000);
    await buy(W(1), C, min(-2)); await buy(W(4), C, min(-1));
    expect(await runMultiIntelStep(db,Date.now()-1)).toMatchObject({note:"partial; counts deferred"});
    const step = await runMultiIntelStep(db,Date.now()+20_000);
    expect(step).not.toBeNull();
    const receipt=asRows(await db.execute(sql`SELECT finished_at FROM pipeline_runs WHERE route='multi-intel-counts'`));
    expect(receipt).toHaveLength(1);
    await runMultiIntelStep(db,Date.now()+20_000);
    expect(asRows(await db.execute(sql`SELECT finished_at FROM pipeline_runs WHERE route='multi-intel-counts'`))).toEqual(receipt);
    const e = (await entry(C))!;
    expect(Number(e.entry_mcap_usd)).toBe(15_000);
    expect((e.snapshot as Record<string, unknown>).conf).toBe(83);
    expect(asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM keel_notifications WHERE mint = ${C}`))[0]!.n).toBe(0);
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

  it("watch list: conf 70-79 is flagged watch, 69 is not; entry and alert only at 80+, entry keeps the frozen conf", async () => {
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at)
      SELECT mint, 'multi:' || wallet_count, 'sent', 1, now(), now() FROM multi_intel ON CONFLICT DO NOTHING`);
    const WT = newTok("WT"), LO = newTok("LQ");
    await tok(WT, 72, 30_000); await tok(LO, 69, 30_000);
    for (const m of [WT, LO]) { await buy(W(1), m, min(-9)); await buy(W(2), m, min(-8)); }
    await refreshMultiIntel(db);
    expect((await cap()).entries).toBe(0);
    const pend = await loadIntelPending(db);
    const wt = pend.find((p) => p.m === WT)!, lo = pend.find((p) => p.m === LO)!;
    expect(wt.w).toBe(true); expect(wt.why).toMatch(/conf 72 < 80/); expect(wt.ck).not.toBeNull();
    expect(lo.w).toBe(false);
    expect(pend.findIndex((p) => p.m === WT)).toBeLessThan(pend.findIndex((p) => p.m === LO));
    expect(await entry(WT)).toBeUndefined();
    await setTok(WT, 79, 31_000);        // still under the 80 floor
    expect((await cap()).entries).toBe(0);
    await setTok(WT, 80, 31_000);        // volume / momentum lifts the score
    expect((await cap()).entries).toBeGreaterThanOrEqual(1);
    expect((await entry(WT))!.source).toBe("live");
    expect(((await entry(WT))!.snapshot as Record<string, unknown>).conf).toBe(80);
    await setTok(WT, 60, 31_000);        // later drop: the frozen entry stays
    await cap();
    expect(((await entry(WT))!.snapshot as Record<string, unknown>).conf).toBe(80);
    expect(await entry(LO)).toBeUndefined();
  });

  it("migration 0034: entries with frozen conf < 77 are soft-excluded everywhere, never re-enter, never re-alert", async () => {
    process.env.NTFY_TOPIC = "keel-test";
    const LOW = newTok("X"), HIGH = newTok("Y");
    await tok(LOW, 75, 30_000); await tok(HIGH, 85, 30_000);
    for (const m of [LOW, HIGH]) { await buy(W(1), m, min(-9)); await buy(W(2), m, min(-8)); }
    await refreshMultiIntel(db);
    await db.execute(sql`INSERT INTO keel_notifications (mint, kind, status, attempts, sent_at, notified_at)
      SELECT mint, 'multi:' || wallet_count, 'sent', 1, now(), now() FROM multi_intel ON CONFLICT DO NOTHING`);
    // Old-rule entries: LOW froze at 75, HIGH at 85.
    for (const [m, c] of [[LOW, 75], [HIGH, 85]] as const) {
      await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_count, entry_mcap_usd, snapshot) VALUES (${m}, now(), 2, 30000, ${JSON.stringify({ conf: c })}::jsonb)`);
      await db.execute(sql`INSERT INTO intel_live (mint, mcap_usd, price_at) VALUES (${m}, 30000, now()) ON CONFLICT DO NOTHING`);
    }
    // Conf 75 is already below the current 80 floor, so the list filter hides LOW before the migration runs.
    expect((await loadIntelCards(db)).some((c) => c.m === LOW)).toBe(false);
    expect((await loadIntelCards(db)).some((c) => c.m === HIGH)).toBe(true);
    expect(await entry(LOW)).toBeDefined();
    const mig = readFileSync("db/migrations/0034_intel_exclude_under_77.sql", "utf8").split(";").map((x) => x.trim()).filter((x) => /^(--[^\n]*\n)*\s*UPDATE intel_entries/.test(x));
    expect(mig).toHaveLength(1);
    await db.execute(sql.raw(mig[0]!));
    const ex = async (m: string) => asRows<Record<string, unknown>>(await db.execute(sql`SELECT excluded_at, excluded_reason FROM intel_entries WHERE mint = ${m}`))[0]!;
    await expect(ex(LOW)).resolves.toMatchObject({ excluded_reason: "frozen conf below 77" });
    expect((await ex(HIGH)).excluded_at).toBeNull();
    const cards = await loadIntelCards(db);
    expect(cards.some((c) => c.m === LOW)).toBe(false);
    expect(cards.some((c) => c.m === HIGH)).toBe(true);
    expect(await loadIntelDetail(db, LOW)).toBeNull();
    expect((await loadIntelDetail(db, HIGH))).not.toBeNull();
    expect((await loadIntelPending(db)).some((p) => p.m === LOW)).toBe(false);
    // Reaches x3 at conf 90 and fresh MC: no re-entry, no new event, no alert.
    await setTok(LOW, 90, 40_000);
    await buy(W(3), LOW, min(-1));
    await refreshMultiIntel(db);
    const before = posts.length;
    await cap();
    expect((await flushMultiIntelAlerts(db, { fetcher: fakeFetch as typeof fetch })).sent).toBe(0);
    expect(posts.length).toBe(before);
    expect(asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM intel_events WHERE mint = ${LOW}`))[0]!.n).toBe(0);
    await refreshIntelLive(db, { maxOhlcv: 0, nowMs: Date.now() + 120_000 });
    expect((await loadIntelCards(db)).some((c) => c.m === LOW)).toBe(false);
    delete process.env.NTFY_TOPIC;
  });

  it("existing entries with frozen conf below 80 stay in the table but are left out of lists, detail and win rate", async () => {
    const LOW = newTok("G"), HIGH = newTok("H");
    await tok(LOW, 79, 30_000); await tok(HIGH, 85, 30_000);
    for (const m of [LOW, HIGH]) { await buy(W(1), m, min(-9)); await buy(W(2), m, min(-8)); }
    await refreshMultiIntel(db);
    for (const [m, c] of [[LOW, 79], [HIGH, 85]] as const) {
      await db.execute(sql`INSERT INTO intel_entries (mint, entry_at, entry_count, entry_mcap_usd, snapshot) VALUES (${m}, now(), 2, 30000, ${JSON.stringify({ conf: c })}::jsonb)`);
      await db.execute(sql`INSERT INTO intel_live (mint, mcap_usd, peak_mcap_usd, price_at) VALUES (${m}, 60000, 60000, now()) ON CONFLICT DO NOTHING`);
    }
    expect(await entry(LOW)).toBeDefined();
    expect((await entry(LOW))!.excluded_at).toBeNull();
    const cards = await loadIntelCards(db);
    expect(cards.some((c) => c.m === LOW)).toBe(false);
    expect(cards.some((c) => c.m === HIGH)).toBe(true);
    expect(await loadIntelDetail(db, LOW)).toBeNull();
    expect(await loadIntelDetail(db, HIGH)).not.toBeNull();
    const scored = statBlock(cards);
    expect(cards.filter((c) => c.m === LOW)).toHaveLength(0);
    expect(scored.total).toBe(cards.filter((c) => !c.lo).length);
    expect(scored.wins).toBeGreaterThanOrEqual(1);
  });

  it("cardFromRow prefers the newer price source and treats a missing price as dead", () => {
    const base = { mint: "X", entry_at: new Date(1000), entry_count: 2, wallet_count: 2, entry_mcap_usd: 10, approx: false };
    expect(cardFromRow({ ...base, live_mcap: 50, live_liq: 9000, live_at: new Date(5000), tok_mcap: 20, tok_liq: 9000, tok_at: new Date(2000) }).c).toBe(50);
    expect(cardFromRow({ ...base, live_mcap: 50, live_at: new Date(1500), tok_mcap: 20, tok_liq: 9000, tok_at: new Date(2000) }).c).toBe(20);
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
