import test from "node:test";
import assert from "node:assert/strict";
import {
  current,
  fallback,
  poolFacts,
  fillPage,
} from "../src/lib/ui/ownership.mjs";
import { lessonGate } from "../scripts/agent-lab/broker.mjs";
import { parseReviewResponse } from "../src/lib/providers.mjs";
import { readFileSync } from "node:fs";
test("fresh GMGN only; zero composite is valid, zero holders is not", () => {
  const g = { holderCount: 370, top10Rate: 0.3307, insiderRate: 0 };
  assert.equal(current({ ...g, at: 1 }, 120002, 120002).holders, null);
  assert.equal(current({...g,at:1}, 1, 120001).top10, 33.07);
  assert.equal(current({...g,at:1}, 1, 120001).insiderPct, 0);
  for (const at of [0, 120002, null, "bad"])
    assert.equal(current(g, at, 120001).holders, null);
  assert.equal(current({ at:1,holderCount: 0 }, 1, 2).holders, null);
});
test("holder order, failover, exact mint and exhaustion", async () => {
  const urls = [];
  const lookup = async (...results) =>
    fallback(
      "mint",
      async (url) => {
        urls.push(url);
        return results.shift();
      },
      "bird",
      "jup",
    );
  assert.equal(
    (await lookup({ success: true, data: { total: 42 } })).holders,
    42,
  );
  assert.equal(
    (await lookup(null, [{ id: "mint", holderCount: 100 }])).holderSource,
    "Jupiter",
  );
  urls.length = 0;
  assert.equal(
    (
      await lookup(
        { success: true, data: { total: 0 } },
        [{ id: "wrong", holderCount: 12 }],
        {
          data: { id: "solana_mint", attributes: { holders: { count: 370 } } },
        },
      )
    ).holders,
    370,
  );
  assert.deepEqual(
    urls.map((u) => new URL(u).hostname),
    ["public-api.birdeye.so", "api.jup.ag", "api.geckoterminal.com"],
  );
  assert.equal(
    (
      await fallback(
        "mint",
        async () => {
          throw Error();
        },
        "",
        "",
      )
    ).holders,
    null,
  );
});
test("page budget advances past misses", async () => {
  let calls = 0;
  const page = Array.from({ length: 500 }, (_, i) => ({
    mint: "m" + i,
    holders: null,
  }));
  const lookup = async () => {
    calls++;
    return { holders: null };
  };
  await fillPage(page, lookup, 1);
  assert.equal(calls, 1);
  await fillPage(page, lookup, 2);
  assert.equal(calls, 2);
});
test("lock is primary only and pool wallets excluded", () => {
  const pairs = [1, 10000].map((usd) => ({
    chainId: "solana",
    baseToken: { address: "m" },
    pairAddress: String(usd),
    liquidity: { usd },
  }));
  const report = {
    mint: "m",
    lpLockedPct: 51,
    markets: [
      { pubkey: "1", lp: { lpLockedPct: 0 } },
      {
        pubkey: "10000",
        lp: { lpLockedPct: 99.998 },
        market: { baseVault: "vault" },
      },
    ],
    topHolders: [
      { owner: "10000", pct: 70 },
      { owner: "other", address: "vault", pct: 12 },
      { owner: "user", pct: 11.33 },
    ],
  };
  const f = poolFacts("m", pairs, report);
  assert.equal(f.largestNonPoolPct, 11.33);
  assert.equal(f.primaryLpLockPct, 99.998);
  assert.equal(f.primaryLiqUsd, 10000);
  report.markets.pop();
  assert.equal(poolFacts("m", pairs, report).primaryLpLockPct, null);
});
test("only approved held-out rules with 20 distinct closed mints", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    mint: "m" + i,
    closed: 1,
    realized: -10,
  }));
  const approvals = { holdoutPassed: true, humanApproved: true };
  assert.equal(lessonGate(rows, approvals).eligible, true);
  assert.equal(lessonGate(rows).eligible, false);
  rows.pop();
  assert.equal(
    lessonGate([...rows, rows[0], { mint: "open", realized: 0 }], approvals)
      .eligible,
    false,
  );
});
test("AI has three choices and no sizing authority", () => {
  const review = (payload) =>
    parseReviewResponse(
      JSON.stringify({
        ...payload,
        reason: "5m buys above 20",
        risk: "Exit below $12K depth",
      }),
    );
  for (const action of ["SUPPORT", "WAIT", "VETO"])
    assert.equal(review({ action }).action, action);
  for (const payload of [
    { action: "BUY" },
    { allow: true },
    { action: "SUPPORT", size: 100 },
  ])
    assert.throws(() => review(payload));
});
test("Codex destination and safe accessible button", () => {
  const src = readFileSync("src/components/ui/codex-link.tsx", "utf8");
  for (const text of [
    "https://scan.codex.io/sol/address/",
    "noopener noreferrer",
    'target="_blank"',
    'aria-label="Open on Codex.io"',
  ])
    assert.ok(src.includes(text));
});
test("one feed uses at most one chain, missing keys skipped, 429 backs off",async()=>{
 const calls=[]
 const original=globalThis.fetch
 try{
 globalThis.fetch=async(url,opts)=>{
 assert.ok(opts.signal)
 calls.push(new URL(url).hostname)
 return new Response("",{status:429,headers:{"retry-after":"60"}})
 }
 // Even if a caller supplies keys, the actual public fetch can never attach them.
 const lookup=m=>fallback(m,undefined,"b","j")
 const page=Array.from({length:1000},(_,i)=>({mint:"many"+i}))
 await Promise.all([fillPage(page,lookup),fillPage(page,lookup)])
 assert.deepEqual(calls,["api.geckoterminal.com"])
 await lookup("next")
 assert.equal(calls.length,1)
 const urls=[]
 await fallback("missing",async url=>{urls.push(url);throw Error("timeout")},"","")
 assert.equal(urls.length,1)
 assert.match(urls[0],/geckoterminal/)
 }finally{globalThis.fetch=original}
})
