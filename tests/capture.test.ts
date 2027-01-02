import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mergeSources, retryableSources, FIELDS, FULL_GROUPS, LIGHT_GROUPS, fieldsForGroups, type SourceResult } from "@/lib/capture/fields";
import { parseDex, dexPairsFor, parseGmgnHolders, parseGmgnInfo, parseJupToken, parseQuote, parseQuotes, parseRugcheck, leanRugcheck, parseGmgnCache } from "@/lib/capture/parsers";
import { analyzeLaunch, compactTx, summarizeFunding, funderOf } from "@/lib/capture/once";
import { quoteAmount } from "@/lib/capture/sources";
import { top10ExclLp, parseRugReport } from "@/lib/market";

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/capture", name), "utf8"));
const COMPUTE = "39nuVgw8RCVC8PgGuuuaa8WoAERA61cTw85oUvBLT2va";

describe("holderPct fix", () => {
  it("treats RugCheck pct as a percent (no x100 for holders <= 1%)", () => {
    const record = { topHolders: [{ address: "A".repeat(32), pct: 0.65 }, { address: "B".repeat(32), pct: 0.5 }, { address: "C".repeat(32), pct: 2.2 }] };
    expect(top10ExclLp(record)).toBeCloseTo(3.35, 5);
  });
  it("COMPUTE top-10 is ~9-14%, not 275%", () => {
    const report = parseRugReport(fx("rugcheck-compute.json"));
    expect(report.top10Pct).not.toBeNull();
    expect(report.top10Pct!).toBeLessThan(20);
  });
});

describe("capture parsers", () => {
  it("RugCheck: pool share, non-SOL quote, Token-2022, insider supply", () => {
    const p = parseRugcheck(COMPUTE, fx("rugcheck-compute.json"));
    expect(p.top10_pct as number).toBeLessThan(20);
    expect(p.pool_supply_pct as number).toBeGreaterThan(80);
    expect(p.quote_is_sol).toBe(false);
    expect(p.quote_mint).toBe("Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh");
    expect(p.token_program).toBe("Token-2022");
    expect(p.token2022_ext).toEqual(expect.arrayContaining(["metadataPointer"]));
    expect(p.deploy_platform).toBe("rapidlaunch");
    expect(p.insider_networks as number).toBeGreaterThan(0);
    expect(p.lp_locked_pct).toBe(100);
    expect(p.mint_revoked).toBe(true);
  });
  it("RugCheck lean raw keeps holders/markets but drops bulky parts", () => {
    const lean = leanRugcheck(fx("rugcheck-compute.json")) as Record<string, unknown>;
    expect(lean.events).toBeUndefined();
    expect(Array.isArray(lean.topHolders)).toBe(true);
    // re-parse from the lean copy gives the same fields
    expect(parseRugcheck(COMPUTE, lean).top10_pct).toEqual(parseRugcheck(COMPUTE, fx("rugcheck-compute.json")).top10_pct);
  });
  it("Jupiter: dev counts, organic, omitted audit keys default to 0/false", () => {
    const p = parseJupToken(fx("jup-compute.json"));
    expect(p.dev_mints).toBe(1817);
    expect(p.dev_migrations).toBe(8);
    expect(p.organic_buyers_24h).toBe(9);
    expect(p.jup_is_sus).toBe(false);
    expect(p.dev_balance_pct).toBe(0);
    expect(p.token_program).toBe("Token-2022");
    expect(p.organic_vol_pct as number).toBeLessThan(5);
    expect(parseJupToken(null).price_usd__why).toBeTruthy();
  });
  it("DexScreener: picks the base pair with the most liquidity; non-SOL quote", () => {
    const pairs = dexPairsFor(COMPUTE, fx("dex-compute.json"));
    const p = parseDex(COMPUTE, pairs);
    expect(p.price_usd).not.toBeNull();
    expect(p.pair_count as number).toBeGreaterThan(0);
    expect(typeof p.quote_is_sol).toBe("boolean");
    expect(parseDex(COMPUTE, []).pair_count).toBe(0);
  });
  it("GMGN info + holders", () => {
    const info = parseGmgnInfo(fx("gmgn-info-sample.json"));
    expect(info.smart_count).toBe(70);
    expect(info.bundler_count).toBe(485);
    expect(info.dev_sold).toBe(true);
    expect(info.dev_migrations).toBe(363);
    const h = parseGmgnHolders(fx("gmgn-holders-compute.json").data);
    expect(h.pool_supply_pct as number).toBeGreaterThan(80);
    expect(String(h.top_holders_in_profit)).toMatch(/^\d+\/\d+$/);
    expect(parseGmgnCache(null).smart_count__why).toBeTruthy();
  });
  it("Jupiter quote: impact %, no route is a landed value, errors keep a reason", () => {
    expect(parseQuote({ priceImpactPct: "0.161" }, 200)).toEqual({ impactPct: 16.1, noRoute: false, error: null });
    expect(parseQuote({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }, 400).noRoute).toBe(true);
    const parsed = parseQuotes([
      { usd: 500, impactPct: 16.1, noRoute: false },
      { usd: 1000, impactPct: null, noRoute: true },
      { usd: 5000, impactPct: null, noRoute: false, error: "HTTP 500" },
    ]);
    expect(parsed.exit_impact_500).toBe(16.1);
    expect(parsed.exit_impact_1k).toBe("no route");
    expect(parsed.exit_impact_5k__why).toMatch(/HTTP 500/);
  });
  it("quote amount never uses float exponents", () => {
    expect(quoteAmount(5000, 1e-9, 9)).toMatch(/^\d+$/);
    expect(quoteAmount(500, 3.3e-6, 6)).toBe(String(Math.floor((500 / 3.3e-6) * 1e6)));
  });
});

describe("merge + completeness", () => {
  const ok = (source: SourceResult["source"], parsed: Record<string, unknown>): SourceResult => ({ source, status: "ok", parsed: parsed as SourceResult["parsed"] });
  it("every field gets a status and counts add up", () => {
    const res = mergeSources(FULL_GROUPS, [ok("dex", { price_usd: 1 })], { lightSnapshot: false });
    expect(res.total).toBe(FIELDS.length);
    expect(res.landed + res.missing + res.errors + res.na).toBe(res.total);
    expect(res.fields.price_usd).toMatchObject({ st: "landed", s: "dex", v: 1 });
  });
  it("primary wins, fallback fills, disagreement kept (never dropped)", () => {
    const res = mergeSources([1], [ok("dex", { price_usd: 1, liq_usd: null }), ok("gecko", { price_usd: 2, liq_usd: 500 }), ok("jup", { price_usd: 1.05 })], { lightSnapshot: true });
    expect(res.fields.price_usd.v).toBe(1);
    expect(res.fields.price_usd.alt).toEqual({ gecko: 2 });
    expect(res.fields.liq_usd).toMatchObject({ v: 500, s: "gecko" });
    expect(res.disagreements).toBe(1);
  });
  it("source down → source_error with reason; answered-but-empty → missing", () => {
    const res = mergeSources([5], [
      { source: "rugcheck", status: "error", http: 429, reason: "HTTP 429 (rate limited)" },
      ok("jup", { mint_revoked: true }),
    ], { lightSnapshot: false });
    expect(res.fields.mint_revoked.st).toBe("landed");
    expect(res.fields.lp_locked_pct.st).toBe("source_error");
    expect(res.fields.lp_locked_pct.r).toMatch(/429/);
    expect(res.fields.jup_is_sus.st).toBe("missing");
  });
  it("n/a: classic SPL has no Token-2022 extensions; no price → no exit quote; light snapshot GMGN-only fields", () => {
    const res = mergeSources([2, 5, 7, 8], [ok("jup", { token_program: "SPL Token" }), ok("rugcheck", {})], { lightSnapshot: true });
    expect(res.fields.token2022_ext.st).toBe("n_a");
    expect(res.fields.transfer_fee_pct.st).toBe("n_a");
    expect(res.fields.exit_impact_500.st).toBe("n_a");
    expect(res.fields.bundler_count.st).toBe("n_a");
  });
  it("retry list skips sources that already hit the cap", () => {
    const list: SourceResult[] = [
      { source: "rugcheck", status: "error", attempts: 1 },
      { source: "gmgn_info", status: "error", attempts: 4 },
      { source: "dex", status: "ok", attempts: 1 },
    ];
    expect(retryableSources(list, 4)).toEqual(["rugcheck"]);
  });
  it("light snapshots cover groups 1,3,6,7,8 only", () => {
    expect(new Set(fieldsForGroups(LIGHT_GROUPS).map((f) => f.group))).toEqual(new Set([1, 3, 6, 7, 8]));
  });
});

describe("helius once-trace analysis", () => {
  const mint = "MintX";
  const tx = (slot: number, payer: string, balances: [string, number, number][]) => ({
    slot,
    transaction: { message: { accountKeys: [{ pubkey: payer }] } },
    meta: {
      preTokenBalances: balances.map(([owner, pre]) => ({ mint, owner, uiTokenAmount: { amount: String(pre) } })),
      postTokenBalances: balances.map(([owner, , post]) => ({ mint, owner, uiTokenAmount: { amount: String(post) } })),
    },
  });
  it("finds launch-window buyers, excludes the curve, ranks early buyers", () => {
    const supply = 1_000_000;
    const txs = [
      compactTx("s1", tx(100, "DEV", [["CURVE", 0, 1_000_000]]), mint),
      compactTx("s2", tx(100, "DEV", [["CURVE", 1_000_000, 900_000], ["DEV", 0, 100_000]]), mint),
      compactTx("s3", tx(101, "B1", [["CURVE", 900_000, 850_000], ["B1", 0, 50_000]]), mint),
      compactTx("s4", tx(110, "LATE", [["CURVE", 850_000, 840_000], ["LATE", 0, 10_000]]), mint),
    ];
    const a = analyzeLaunch(txs, supply, new Set());
    expect(a.launchSlot).toBe(100);
    expect(a.deployer).toBe("DEV");
    expect(a.windowBuyers.map((b) => b.owner)).toEqual(["DEV", "B1"]);
    expect(a.earlyBuyers.map((b) => b.owner)).toEqual(["DEV", "B1", "LATE"]);
  });
  it("funding: payer is the funder; shared groups and deployer-funded counted", () => {
    expect(funderOf({ transaction: { message: { accountKeys: [{ pubkey: "F" }, { pubkey: "W" }] } } }, "W")).toBe("F");
    const s = summarizeFunding([
      { wallet: "DEV", funder: "CEX" },
      { wallet: "B1", funder: "DEV" },
      { wallet: "B2", funder: "DEV" },
      { wallet: "H1", funder: null, note: "busy wallet (1000+ txs, not traced)" },
    ], "DEV");
    expect(s.deployer_funder).toBe("CEX");
    expect(s.traced_wallets).toBe(3);
    expect(s.shared_funder_groups).toBe(1);
    expect(s.largest_shared_funder).toBe(2);
    expect(s.funded_by_deployer).toBe(2);
  });
  it("does not retry Gecko after Dex recovers, but keeps fallback eligible if Dex is still missing",()=>{
    const gecko:SourceResult={source:"gecko",status:"error",attempts:1};
    expect(retryableSources([gecko,{source:"dex",status:"ok",parsed:{pair_count:1}}],4)).toEqual([]);
    expect(retryableSources([gecko,{source:"dex",status:"ok",parsed:{pair_count:0}}],4)).toEqual(["gecko"]);
  });

});
