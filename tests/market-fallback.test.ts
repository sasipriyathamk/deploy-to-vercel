import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { getDexSnapshots } from "@/lib/market";
import { isCurveDex, jupRowFrom, planFallback, suspectReason, type GmgnRow, type TokenCtx } from "@/lib/market-fallback";
import { publishReading } from "@/lib/logic/confidence";
import { mergeVenue, venueFromDex } from "@/lib/logic/venue";
import { marketSwitched } from "@/lib/pipeline";
import { emptySnapshot } from "@/lib/market";
import type { MarketSnapshot } from "@/lib/logic/funnel";

const NOW = Date.now();
const snap = (o: Partial<MarketSnapshot> = {}): MarketSnapshot => ({ ...emptySnapshot("dexscreener"), pairCount: 1, priceUsd: 0.0001, mcapUsd: 100_000, liqUsd: 20_000, volH1: 5_000, volM5: 400, dexId: "pumpswap", ...o });
const gm = (o: Partial<GmgnRow> = {}): GmgnRow => ({ at: NOW - 60_000, mcap: 100_000, liq: 20_000, vol1h: 5_000, price: 0.0001, exchange: "pump_amm", buys1h: 10, sells1h: 8, change1h: 5, ...o });
const ctx = (o: Partial<TokenCtx> = {}): TokenCtx => ({ gmgn: gm(), prevSource: null, ...o });
const jup = (o: Record<string, unknown> = {}) => jupRowFrom({ mcap: 100_000, usdPrice: 0.0001, liquidity: 20_000, graduatedPool: null, stats1h: { buyVolume: 3000, sellVolume: 2000, numBuys: 30, numSells: 20, priceChange: 4 }, ...o });

describe("venue and curve ids", () => {
  it("meteora virtual curve and LaunchLab are curves, provider names are not venues", () => {
    expect(venueFromDex("meteoradbc")?.graduated).toBe(false);
    expect(venueFromDex("launchlab")?.graduated).toBe(false);
    expect(venueFromDex("meteora")?.graduated).toBe(true);
    expect(venueFromDex("pumpswap")?.graduated).toBe(true);
    expect(venueFromDex("geckoterminal")).toBeNull();
    expect(isCurveDex("pumpfun")).toBe(true);
    expect(isCurveDex("pumpswap")).toBe(false);
  });
  it("graduated stays sticky against a stale curve quote, unless a fallback source says otherwise", () => {
    expect(mergeVenue("pump.amm", true, "pumpfun").graduated).toBe(true);
    expect(mergeVenue("pump.fun", true, "pumpfun", false).graduated).toBe(false);
    expect(mergeVenue("pump.fun", false, "pumpfun", true).graduated).toBe(true);
    expect(mergeVenue("pump.amm", true, "geckoterminal").graduated).toBe(true);
  });
});

describe("when does Dex need a second opinion", () => {
  it("healthy, genuine zero volume and a genuine low liquidity are left alone", () => {
    expect(suspectReason(snap(), ctx(), NOW)).toBeNull();
    expect(suspectReason(snap({ volH1: 0, volM5: 0 }), ctx(), NOW)).toBeNull();
  });
  it("empty, curve pair, MC divergence, null liquidity or volume are suspect", () => {
    expect(suspectReason(snap({ priceUsd: null, mcapUsd: null }), ctx(), NOW)).toBe("no_data");
    expect(suspectReason(snap({ pairCount: 0 }), ctx(), NOW)).toBe("no_data");
    expect(suspectReason(snap({ dexId: "meteoradbc" }), ctx(), NOW)).toBe("curve_pair");
    expect(suspectReason(snap({ mcapUsd: 29_800 }), ctx(), NOW)).toBe("mc_diverge");
    expect(suspectReason(snap({ liqUsd: null }), ctx(), NOW)).toBe("partial_null");
    expect(suspectReason(snap({ volH1: null }), ctx(), NOW)).toBe("partial_null");
  });
  it("stale GMGN is not used to doubt Dex", () => {
    expect(suspectReason(snap({ mcapUsd: 29_800 }), ctx({ gmgn: gm({ at: NOW - 3 * 3_600_000 }) }), NOW)).toBeNull();
  });
  it("hysteresis: 20% off flips nothing on Dex, but a token already on a fallback stays on it until within 15%", () => {
    expect(suspectReason(snap({ mcapUsd: 120_000 }), ctx(), NOW)).toBeNull();
    expect(suspectReason(snap({ mcapUsd: 120_000 }), ctx({ prevSource: "jupiter" }), NOW)).toBe("mc_diverge");
    expect(suspectReason(snap({ mcapUsd: 108_000 }), ctx({ prevSource: "jupiter" }), NOW)).toBeNull();
  });
});

describe("fallback plans", () => {
  it("BITGOIN: curve pair + Jupiter graduated pool -> re-read that pool", () => {
    const p = planFallback("curve_pair", snap({ dexId: "meteoradbc", liqUsd: null }), jup({ graduatedPool: "POOL" }), ctx(), NOW);
    expect(p).toMatchObject({ kind: "pool", pool: "POOL" });
  });
  it("curve pair, token still on the curve: keep Dex, and say it is NOT migrated", () => {
    const p = planFallback("curve_pair", snap({ dexId: "pumpfun" }), jup(), ctx({ gmgn: gm({ exchange: "pump" }) }), NOW);
    expect(p).toMatchObject({ kind: "keep", migrated: false });
  });
  it("curve pair with no Jupiter row and no GMGN: no verdict, nothing changes", () => {
    const p = planFallback("curve_pair", snap({ dexId: "pumpfun" }), null, ctx({ gmgn: null }), NOW);
    expect(p).toMatchObject({ kind: "keep", migrated: null });
  });
  it("Dex empty: Jupiter first, then fresh GMGN, else keep", () => {
    expect(planFallback("no_data", snap({ priceUsd: null, mcapUsd: null }), jup(), ctx(), NOW).kind).toBe("jupiter");
    expect(planFallback("no_data", snap({ priceUsd: null, mcapUsd: null }), null, ctx(), NOW).kind).toBe("gmgn");
    expect(planFallback("no_data", snap({ priceUsd: null, mcapUsd: null }), null, ctx({ gmgn: gm({ at: NOW - 3_600_000 }) }), NOW).kind).toBe("keep");
  });
  it("MC off: switch only when Jupiter and GMGN agree with each other", () => {
    expect(planFallback("mc_diverge", snap({ mcapUsd: 29_800 }), jup(), ctx(), NOW).kind).toBe("jupiter");
    expect(planFallback("mc_diverge", snap({ mcapUsd: 29_800 }), jup({ mcap: 60_000 }), ctx(), NOW).kind).toBe("keep");
  });
  it("null liquidity or volume are filled only when Jupiter's MC matches the same pool", () => {
    expect(planFallback("partial_null", snap({ liqUsd: null }), jup(), ctx(), NOW).kind).toBe("fill");
    expect(planFallback("partial_null", snap({ liqUsd: null }), jup({ mcap: 500_000 }), ctx(), NOW).kind).toBe("keep");
  });
});

describe("smoother is skipped on a source or exchange switch", () => {
  it("publishReading force publishes a big jump at once, the normal path holds it", () => {
    expect(publishReading({ established: true, current: 64, pending: null, next: 84 })).toEqual({ value: 64, pending: 84 });
    expect(publishReading({ established: true, current: 64, pending: null, next: 84, force: true })).toEqual({ value: 84, pending: null });
  });
  it("marketSwitched: source family or exchange change only", () => {
    const t = (marketSource: string | null, dexId: string | null) => ({ marketSource, dexId });
    expect(marketSwitched(t(null, "pumpswap"), snap())).toBe(false);
    expect(marketSwitched(t("dexscreener", "pumpswap"), snap({ source: "dex+jupiter" }))).toBe(false);
    expect(marketSwitched(t("dexscreener", "meteoradbc"), snap({ source: "dex_pair", dexId: "meteora" }))).toBe(true);
    expect(marketSwitched(t("dexscreener", "pumpswap"), snap({ source: "jupiter" }))).toBe(true);
    expect(marketSwitched(t("jupiter", "pumpswap"), snap({ source: "dexscreener" }))).toBe(true);
    expect(marketSwitched(t("dexscreener", "pumpfun"), snap({ dexId: "pumpswap" }))).toBe(true);
    expect(marketSwitched(t("dexscreener", "pumpswap"), snap({ dexId: "geckoterminal", source: "geckoterminal" }))).toBe(true);
  });
});

// ---- end to end through getDexSnapshots with a stubbed network ----

const SOL = "So11111111111111111111111111111111111111112";
const pair = (mint: string, o: Record<string, unknown> = {}) => ({
  dexId: "pumpswap", pairAddress: `pair${mint.slice(0, 6)}`, baseToken: { address: mint, symbol: "TKN", name: "Token" }, quoteToken: { address: SOL, symbol: "SOL", name: "SOL" },
  priceUsd: "0.0001", liquidity: { usd: 20_000 }, marketCap: 100_000, fdv: 100_000, volume: { m5: 400, h1: 5_000, h6: 9_000, h24: 20_000 }, txns: { m5: { buys: 5, sells: 4 }, h1: { buys: 50, sells: 40 } }, ...o,
});
type Route = (url: string) => Response | Promise<Response> | null;
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

describe("getDexSnapshots fallback chain", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const calls: string[] = [];
  const net = (route: Route) => vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    return (await route(url)) ?? json({}, 404);
  });
  const dexCalls = () => calls.filter((u) => u.includes("tokens/v1/solana")).length;
  const jupCalls = () => calls.filter((u) => u.includes("lite-api.jup.ag")).length;
  const pairCalls = () => calls.filter((u) => u.includes("/dex/pairs/solana/")).length;
  const seed = (mint: string, o: { gmgn?: unknown; source?: string } = {}) => db.execute(sql`INSERT INTO tokens (mint, symbol, status, gmgn, market_source) VALUES (${mint}, 'T', 'watching', ${o.gmgn ? JSON.stringify(o.gmgn) : null}::jsonb, ${o.source ?? null})`);
  const force = () => ({ freshAfter: new Date(Date.now() + 5_000) });

  beforeAll(async () => { await applyMigrations(db); }, 60_000);
  afterEach(() => { vi.unstubAllGlobals(); calls.length = 0; });

  it("healthy Dex: one Dex call, zero fallback calls", async () => {
    const m = "HealthyMint1111111111111111111111111111pump";
    net((u) => (u.includes("tokens/v1/solana") ? json([pair(m)]) : null));
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s.source).toBe("dexscreener");
    expect([dexCalls(), jupCalls(), pairCalls()]).toEqual([1, 0, 0]);
  });

  it("genuine zero volume on a healthy pool never triggers a fallback", async () => {
    const m = "ZeroVolMint1111111111111111111111111111pump";
    net((u) => (u.includes("tokens/v1/solana") ? json([pair(m, { volume: { m5: 0, h1: 0, h6: 0, h24: 10 } })]) : null));
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s.volH1).toBe(0);
    expect(jupCalls()).toBe(0);
  });

  it("BITGOIN: Dex returns the dead curve pool, Jupiter names the live pool, Dex-by-pair-address supplies it", async () => {
    const m = "BitgoinLike11111111111111111111111111111pump";
    await seed(m, { gmgn: { at: Date.now() - 30_000, mcapUsd: 235_000, exchange: "meteora_damm_v2" } });
    net((u) => {
      if (u.includes("tokens/v1/solana")) return json([pair(m, { dexId: "meteoradbc", pairAddress: "DEADCURVE", liquidity: null, marketCap: 29_800, fdv: 29_800, volume: {} })]);
      if (u.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 235_000, usdPrice: 0.000235, liquidity: 37_000, graduatedPool: "LIVEPOOL", stats1h: { buyVolume: 15_000, sellVolume: 13_000, numBuys: 100, numSells: 80, priceChange: 20 } }]);
      if (u.includes("/dex/pairs/solana/LIVEPOOL")) return json({ pairs: [pair(m, { dexId: "meteora", pairAddress: "LIVEPOOL", liquidity: { usd: 37_000 }, marketCap: 236_000, fdv: 236_000, volume: { m5: 900, h1: 28_000, h6: 60_000, h24: 90_000 } })] });
      return null;
    });
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s).toMatchObject({ source: "dex_pair", dexId: "meteora", poolAddress: "LIVEPOOL", migrated: true, liqUsd: 37_000, volH1: 28_000 });
    expect(s.mcapUsd).toBeGreaterThan(200_000);
    expect(mergeVenue("pump.fun", false, s.dexId, s.migrated).graduated).toBe(true);
  });

  it("curve pool and the pair-address read fails: Jupiter alone carries the token", async () => {
    const m = "PairFails1111111111111111111111111111111pump";
    net((u) => {
      if (u.includes("tokens/v1/solana")) return json([pair(m, { dexId: "meteoradbc", liquidity: null, marketCap: 29_800, fdv: 29_800 })]);
      if (u.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 235_000, usdPrice: 0.000235, liquidity: 37_000, graduatedPool: "LIVEPOOL", stats1h: { buyVolume: 15_000, sellVolume: 13_000 } }]);
      return json({}, 500);
    });
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s).toMatchObject({ source: "jupiter", mcapUsd: 235_000, liqUsd: 37_000, volH1: 28_000, dexId: "migrated_pool", migrated: true });
  });

  it("a real curve token stays on Dex and is marked not migrated", async () => {
    const m = "RealCurve111111111111111111111111111111pump";
    await seed(m, { gmgn: { at: Date.now() - 30_000, mcapUsd: 20_000, exchange: "pump" } });
    net((u) => {
      if (u.includes("tokens/v1/solana")) return json([pair(m, { dexId: "pumpfun", liquidity: null, marketCap: 20_000, fdv: 20_000 })]);
      if (u.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 20_000, usdPrice: 0.00002, liquidity: 9_000, graduatedPool: null }]);
      return null;
    });
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s).toMatchObject({ source: "dexscreener", dexId: "pumpfun", migrated: false });
    expect(s.liqUsd).toBeNull(); // curve liquidity is not invented
    expect(pairCalls()).toBe(0);
  });

  it("pool-specific missing fields cannot be topped up by token-level Jupiter aggregate", async () => {
    const m = "PartialNull11111111111111111111111111111pump";
    net((u) => {
      if (u.includes("tokens/v1/solana")) return json([pair(m, { liquidity: null, volume: {} })]);
      if (u.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 101_000, usdPrice: 0.0001, liquidity: 18_000, stats1h: { buyVolume: 2_000, sellVolume: 1_000, numBuys: 9, numSells: 7 } }]);
      return null;
    });
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s).toMatchObject({ source: "dexscreener", liqUsd: null, volH1: null, mcapUsd: 100_000 });
  });

  it("Dex down (HTTP 500): Jupiter carries the token; credits: one extra keyless call, cached for 5 min", async () => {
    const m = "DexDown11111111111111111111111111111111pump";
    net((u) => {
      if (u.includes("tokens/v1/solana")) return json({}, 500);
      if (u.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 50_000, usdPrice: 0.00005, liquidity: 12_000, stats1h: { buyVolume: 1_000, sellVolume: 500 } }]);
      return null;
    });
    const a = (await getDexSnapshots(db, [m], force())).get(m)!;
    expect(a).toMatchObject({ source: "jupiter", mcapUsd: 50_000, volH1: 1_500 });
    await getDexSnapshots(db, [m], force());
    expect(jupCalls()).toBe(1);
    expect(dexCalls()).toBe(2);
  });

  it("Dex down and Jupiter down: stored fresh GMGN, then (nothing at all) the original error", async () => {
    const withG = "DexDownGmgn111111111111111111111111111pump";
    const none = "DexDownNone111111111111111111111111111pump";
    await seed(withG, { gmgn: { at: Date.now() - 60_000, mcapUsd: 70_000, priceUsd: 0.00007, liqUsd: 15_000, volume1h: 9_000, exchange: "pump_amm" } });
    net((u) => (u.includes("tokens/v1/solana") || u.includes("jup.ag") ? json({}, 500) : null));
    const g = (await getDexSnapshots(db, [withG])).get(withG)!;
    expect(g).toMatchObject({ source: "gmgn", mcapUsd: 70_000, volH1: 9_000 });
    await expect(getDexSnapshots(db, [none])).rejects.toThrow(/DexScreener HTTP 500/);
  });

  it("a flapping source does not flip back and forth inside the hysteresis band", async () => {
    const m = "Flapper111111111111111111111111111111111pump";
    await seed(m, { source: "jupiter", gmgn: { at: Date.now() - 30_000, mcapUsd: 100_000, exchange: "pump_amm" } });
    // Dex is 12% from GMGN: inside the 15% back-switch band, so Dex is accepted without any Jupiter call
    net((u) => (u.includes("tokens/v1/solana") ? json([pair(m, { marketCap: 112_000, fdv: 112_000 })]) : null));
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s.source).toBe("dexscreener");
    expect(jupCalls()).toBe(0);
  });
});

describe("Dex rate limited (429)", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  beforeAll(async () => { await applyMigrations(db); }, 60_000);
  afterEach(() => vi.unstubAllGlobals());
  it("a 429 falls through to Jupiter instead of failing the batch", async () => {
    const m = "Limited1111111111111111111111111111111pump";
    vi.stubGlobal("fetch", async (input: unknown) => {
      const url = String(input);
      if (url.includes("tokens/v1/solana")) return new Response("slow down", { status: 429, headers: { "retry-after": "20" } });
      if (url.includes("lite-api.jup.ag")) return json([{ id: m, mcap: 40_000, usdPrice: 0.00004, liquidity: 9_000, stats1h: { buyVolume: 500, sellVolume: 500 } }]);
      return json({}, 404);
    });
    const s = (await getDexSnapshots(db, [m])).get(m)!;
    expect(s).toMatchObject({ source: "jupiter", mcapUsd: 40_000 });
  });
});
