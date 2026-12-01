import { afterEach, describe, expect, it } from "vitest";
import { allowance, mergeCandidates, parseDexList, parseGmgnRank, parseGmgnSignals, prefilter, rankNew, signalToRankRow } from "@/lib/sources/plan";
import { metricsFromRank } from "@/lib/gmgn/scores";
import { sourceLabelsOf } from "@/lib/sources/labels";
import { sourcesIngestEnabled, WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";

const A = "BP8ePiAxbcf4j1c6SzSZ1yZj1suKLSv5UQLstK1Hpump";
const B = "DtcicPCKTKeAh7TDEzTym3hXeoHAoMiBdYJhMYxZpump";
const now = Date.now();

describe("extra sources", () => {
  it("parses GMGN rank, signals and Dex lists (Solana only)", () => {
    const rank = parseGmgnRank({ code: 0, data: { code: 0, data: { rank: [{ address: A, market_cap: 50_000, liquidity: 9_000, creation_timestamp: Math.floor(now / 1000) - 3600 }, { address: "0xabc" }] } } });
    expect(rank).toHaveLength(1);
    expect(rank[0]).toMatchObject({ mint: A, sources: ["gmgn_trending"], mcapUsd: 50_000 });
    expect(rank[0].createdAt).toBeGreaterThan(now - 3_700_000);
    const sig = parseGmgnSignals({ code: 0, data: [[{ token_address: B, signal_type: 12, market_cap: 30_000, data: { chain: "sol", usd_market_cap: 31_000, liquidity: 8_000, total_supply: 1e9, smart_degen_count: 4 } }], [{ token_address: A, signal_type: 4, data: { chain: "sol", market_cap: 1 } }, { token_address: A, signal_type: 99 }]] });
    expect(sig.map((c) => [c.mint, c.sources[0]])).toEqual([[B, "gmgn_smart"], [A, "dex_trending"]]);
    expect(metricsFromRank(signalToRankRow({ token_address: B, data: { usd_market_cap: 31_000, total_supply: 1e9, smart_degen_count: 4 } })).smartDegen).toBe(4);
    expect(parseDexList([{ chainId: "solana", tokenAddress: A }, { chainId: "bsc", tokenAddress: "0x60EfD96151a2f2EF2F2C4cF1A110583AE1017777" }], "dex_boost")).toHaveLength(1);
  });

  it("dedupes across sources, keeps every label, best source first", () => {
    const merged = mergeCandidates([parseDexList([{ chainId: "solana", tokenAddress: A }], "dex_boost"), [{ mint: A, sources: ["gmgn_smart"], mcapUsd: 40_000, liqUsd: 9_000, createdAt: null, gmgnRow: { address: A } }]]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sources).toEqual(["gmgn_smart", "dex_boost"]);
    expect(merged[0].mcapUsd).toBe(40_000);
    expect(merged[0].gmgnRow).not.toBeNull();
  });

  it("prefilter skips dead, unpriced, no-liquidity, above-cap and old tokens before enrichment", () => {
    expect(prefilter({ mcapUsd: 10_999, liqUsd: 5_000, createdAt: null })).toBe("dead_mc");
    expect(prefilter({ mcapUsd: null, liqUsd: 5_000, createdAt: null })).toBe("no_mc");
    expect(prefilter({ mcapUsd: 50_000, liqUsd: 0, createdAt: null })).toBe("no_liq");
    expect(prefilter({ mcapUsd: 600_001, liqUsd: 50_000, createdAt: null })).toBe("above_cap");
    expect(prefilter({ mcapUsd: 50_000, liqUsd: 9_000, createdAt: now - 80 * 3_600_000 }, now)).toBe("too_old");
    expect(prefilter({ mcapUsd: 11_000, liqUsd: 5_000, createdAt: now - 3_600_000 }, now)).toBeNull();
    expect(prefilter({ mcapUsd: 600_000, liqUsd: 5_000, createdAt: null })).toBeNull();
  });

  it("caps per run and per day, smart signals first", () => {
    expect(allowance(0)).toBe(10);
    expect(allowance(145)).toBe(5);
    expect(allowance(200)).toBe(0);
    const ranked = rankNew([
      { mint: A, sources: ["dex_paid"], mcapUsd: 20_000, liqUsd: 1, createdAt: null, gmgnRow: null },
      { mint: B, sources: ["gmgn_kol"], mcapUsd: 90_000, liqUsd: 1, createdAt: null, gmgnRow: {} },
    ]);
    expect(ranked[0].mint).toBe(B);
    expect(sourceLabelsOf("{dex_boost,gmgn_smart,bogus}")).toEqual(["gmgn_smart", "dex_boost"]);
  });
});

describe("sources ingest switch", () => {
  const prevEnabled = process.env.SOURCES_ENABLED;
  afterEach(() => {
    if (prevEnabled == null) delete process.env.SOURCES_ENABLED;
    else process.env.SOURCES_ENABLED = prevEnabled;
  });

  it("is off by default so Keel only ingests from tracked wallets", () => {
    delete process.env.SOURCES_ENABLED;
    expect(sourcesIngestEnabled()).toBe(false);
  });

  it("turns back on only when SOURCES_ENABLED=1", () => {
    process.env.SOURCES_ENABLED = "1";
    expect(sourcesIngestEnabled()).toBe(true);
    process.env.SOURCES_ENABLED = "true";
    expect(sourcesIngestEnabled()).toBe(false);
  });

  it("hides source-only tokens unless a tracked wallet bought them", () => {
    expect(WALLET_ORIGIN_SQL).toContain("discovery_source IS NULL");
    expect(WALLET_ORIGIN_SQL).toContain("raw_events");
    expect(WALLET_ORIGIN_SQL).toContain("wallets");
  });
});
