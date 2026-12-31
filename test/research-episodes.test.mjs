import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createResearchRunner } from "../src/lib/research/portfolios.mjs";
import { createObserver } from "../src/lib/research/observations.mjs";
import { createJupiterQuotes } from "../src/lib/research/jupiter-quote.mjs";
import { readEpisodes, verifiedClosed } from "../src/lib/research/episode-store.mjs";
import { cycle } from "../src/lib/engine.mjs";
import { providers } from "../src/lib/providers.mjs";
import { candidateQuotes } from "../src/lib/agent-coverage.mjs";
import { gate, ownershipTop10, poolAddressSet } from "../src/lib/rules.mjs";

const db = new PGlite();
const query = async (sql, args = []) => (await db.query(sql, args)).rows;
const at = 1798266000000;
const mint = "JBfA7XS64uQ2dxY2MqMCCFSgsyoAnwBtPkFnSZ8Bpump";
const market = {
  mint,
  price: 1,
  mc: 30000,
  liq: 25000,
  age: 40,
  buys: 30,
  sells: 10,
  volume: 20000,
  change: 5,
  hour: 20,
};
const risk = {
  mint,
  creator: "creator",
  rugged: false,
  score_normalised: 10,
  token: { mintAuthority: null, freezeAuthority: null },
  topHolders: Array.from({ length: 10 }, (_, i) => ({ owner: "user" + i, pct: 2 })),
};
const candidate = {
  mint,
  source: "tracked",
  attempt: 1,
  lockId: String(BigInt(at) * 1000n - 123n),
  wallets: 0,
};
const input = {
  at,
  candidate,
  market,
  risk,
  review: { action: "SUPPORT" },
  sol: { decimals: 6, solUsdMicros: 100000000, solObservedAt: at },
};
const fallback = async () => ({ quality: "Provider unavailable", reason: "timeout" });
const runner = (quote = fallback) =>
  createResearchRunner({ query, observe: createObserver({ quote, now: () => at }) });
const opens = (rows) =>
  rows
    .filter((x) => x.status === "Open")
    .map((r) => r.portfolio)
    .sort();
before(async () => {
  const sql = readFileSync("db/migrations/0076_keel_research_episodes.sql", "utf8");
  await db.exec(sql);
  await db.exec(sql);
  for (const file of ["0077_keel_research_runtime", "0078_keel_research_memory"])
    await db.exec(readFileSync("db/migrations/" + file + ".sql", "utf8"));
});
beforeEach(async () => db.exec("truncate public.keel_research_delayed,public.keel_research_episodes"));
after(async () => db.close());

test("migration and retry are idempotent, 4 rows, no Primary tables required", async () => {
  const run = runner();
  const snapshot = structuredClone(input);
  const event = {
    ...input,
    regime: "Strong",
    dataDegraded: true,
    market: {
      ...market,
      field_sources: { change: "tokens.gmgn" },
      used_cache: true,
      cache_age_sec: 18,
      missing_fields: [],
    },
  };
  await Promise.all([run(event), run(event)]);
  const rows = await readEpisodes(query, mint, candidate.lockId);
  assert.deepEqual(opens(rows), ["A", "A0", "C", "I"]);
  assert.deepEqual(input, snapshot);
  for (const row of rows) {
    assert.equal(row.policy_version, "keel-research-6.1");
    assert.equal(row.regime, "Strong");
    assert.equal(row.data_degraded, true);
    assert.equal(row.score_card, 100);
    assert.equal(row.used_cache, true);
    assert.equal(row.field_sources.change, "tokens.gmgn");
    assert.equal(row.cache_age_sec, 18);
    assert.equal(row.lock_id, candidate.lockId);
  }
  assert.equal(
    (
      await query(
        "select (extract(epoch from locked_at)*1000000)::bigint::text as id from keel_research_episodes limit 1",
      )
    )[0].id,
    candidate.lockId,
  );
  await assert.rejects(run({ ...event, regime: "Degraded" }));
});

test("explicit outage only opens A0 and I, retry never overwrites their entries", async () => {
  const run = runner();
  const rows = await run({ ...input, review: { status: "unavailable" } });
  assert.deepEqual(opens(rows), ["A0", "I"]);
  assert.equal(rows.find((x) => x.portfolio === "I").ai_status, "unavailable");
  const updated = await runner()({ ...input, at: at + 600000, market: { ...market, price: 1.1 } });
  assert.equal(updated.find((x) => x.portfolio === "I").entry_price, 1);
  assert.equal(updated.find((x) => x.portfolio === "A").entry_price, 1.1);
});
for (const action of ["WAIT", "VETO", undefined, "BUY"]) {
  test("I does not bypass " + String(action), async () => {
    const rows = await runner()({ ...input, review: { action } });
    assert.deepEqual(opens(rows), ["A0"]);
  });
}
test("only C bypasses the 80/85 score and records rejected-outcome identity", async () => {
  const q = { ...market, liq: 15200, buys: 13 };
  assert.equal(gate(q, risk), "Score 80 below entry");
  assert.equal(gate({ ...q, wallets: 2 }, risk), 80);
  const rows = await runner()({ ...input, market: q, candidate: { ...candidate, attempt: 4 } });
  assert.deepEqual(opens(rows), ["C"]);
  assert.equal(Date.parse(rows[0].rejection_at), at);
  assert.equal(rows[0].score_card, 80);
});
for (const [why, updates] of [
  ["sniper", { candidate: { ...candidate, source: "sniper_source" } }],
  ["safety", { risk: { ...risk, rugged: true } }],
  ["thin", { market: { ...market, liq: 0 } }],
  ["expired", { at: at + 3600001 }],
  ["missing", { market: { ...market, change: null } }],
]) {
  test("no Jupiter call on " + why, async () => {
    let calls = 0;
    const rows = await runner(async () => {
      calls++;
      return fallback();
    })({ ...input, ...updates });
    assert.equal(calls, 0);
    assert.deepEqual(opens(rows), []);
    if (why === "sniper") assert.ok(rows.every((x) => x.status === "Review"));
  });
}

for (const [quality, httpStatus, reason, code] of [
  ["Excessive impact", 200, undefined, null],
  ["Provider unavailable", 429, "rate_limited", "jupiter_429"],
  ["Provider unavailable", null, "timeout", "timeout"],
  ["Missing buy route", 400, "NO_ROUTES_FOUND", "no_route"],
  ["Missing reverse route", 400, "NO_ROUTES_FOUND", "no_route"],
  ["Stale quote", null, "expired_pair", "expired_pair"],
]) {
  test("observational " + quality + " " + code, async () => {
    const run = runner(async () => ({ quality, httpStatus, reason, retryAt: at + 60000 }));
    const rows = await run(input);
    assert.equal(opens(rows).length, 4);
    for (const row of rows) {
      assert.equal(row.entry_price, 1);
      assert.equal(row.execution_class, quality);
      assert.equal(row.quote_source, "synthetic_fallback");
      assert.equal(row.is_synthetic_quote, true);
      assert.equal(row.jupiter_error_code, code);
    }
  });
}

function live(exitMissing = false) {
  let time = at;
  const calls = [];
  const quote = createJupiterQuotes({
    now: () => time,
    apiKey: "",
    fetchImpl: async (url) => {
      const p = Object.fromEntries(new URL(url).searchParams);
      calls.push(p);
      if (exitMissing && time !== at)
        return Response.json({ errorCode: "NO_ROUTES_FOUND" }, { status: 400 });
      const outAmount = p.outputMint === mint ? "25000000" : time === at ? "249000000" : "550000000";
      return Response.json({
        ...p,
        inAmount: p.amount,
        outAmount,
        otherAmountThreshold: outAmount,
        routePlan: [{ swapInfo: { ammKey: "pool" } }],
        priceImpactPct: "0.001",
      });
    },
  });
  const observe = createObserver({ quote, now: () => time });
  return { run: createResearchRunner({ query, observe }), calls, advance: () => (time += 120000) };
}
for (const lost of [false, true])
  test("6A buy, reverse, exit and Phase 6F synthetic isolation, lost=" + lost, async () => {
    const { run, calls, advance } = live(lost);
    const rows = await run(input);
    assert.equal(calls.length, 2);
    assert.equal(rows[0].is_synthetic_quote, false);
    assert.equal(rows[0].out_amount, "25000000");
    assert.equal(rows[0].round_trip_impact_pct, 0.4);
    assert.equal(rows[0].price_impact_pct, 0.1);
    const later = advance();
    const closed = await run({
      ...input,
      at: later,
      market: { ...market, price: 2.2 },
      sol: { ...input.sol, solObservedAt: later },
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].amount, "25000000");
    assert.ok(closed.every((r) => r.status === "Closed" && r.is_synthetic_quote === lost));
    assert.equal(closed[0].execution_class, lost ? "Exit route disappeared" : "Verified quote");
    assert.equal(closed[0].entry_evidence.execution_class, "Verified quote");
    if (!lost) assert.ok(Math.abs(closed[0].pnl - 30) < 1e-8);
    assert.equal((await verifiedClosed(query, new Date(0))).length, lost ? 0 : 4);
    assert.deepEqual(opens(await run(input)), []);
  });

test("short jittered retry, concurrent deduplication, freshness and 20 second expiry", async () => {
  let time = at,
    calls = 0;
  const observe = createObserver({
    now: () => time,
    random: () => 0.5,
    sleep: async (ms) => {
      assert.ok(ms >= 100 && ms <= 200);
      time += ms;
    },
    quote: async () =>
      ++calls === 1
        ? { httpStatus: 429, retryAt: at }
        : { quality: "Excessive impact", expiresAt: time + 10000 },
  });
  const request = { mode: "entry", mint };
  const [r] = await Promise.all([observe(request), observe(request)]);
  assert.equal(calls, 2);
  assert.equal(r.retried429, true);
  time += 11000;
  assert.equal((await observe(request)).execution_class, "Stale quote");
  time += 10000;
  await observe(request);
  assert.equal(calls, 3);
});

test("no-key 429 uses one brief retry through the 6A adapter then backs off", async () => {
  let time = at,
    calls = 0;
  const quote = createJupiterQuotes({
    apiKey: "",
    shortFirstBackoff: true,
    now: () => time,
    fetchImpl: async () => {
      calls++;
      return new Response(null, { status: 429 });
    },
  });
  const observe = createObserver({
    quote,
    now: () => time,
    sleep: async (ms) => {
      assert.ok(ms >= 350 && ms <= 500);
      time += ms;
    },
  });
  const r = await observe({ ...input.sol, mint, mode: "entry" });
  assert.equal(r.jupiter_error_code, "jupiter_429");
  assert.equal(r.retried429, true);
  assert.equal(calls, 2);
});

test("a vanished route during a mark stays open and records the observation", async () => {
  const { run, advance } = live(true);
  await run(input);
  const later = advance();
  const rows = await run({ ...input, at: later, sol: { ...input.sol, solObservedAt: later } });
  assert.equal(rows[0].mark_evidence.execution_class, "Exit route disappeared");
  assert.equal(rows[0].status, "Open");
  assert.equal(rows[0].exit_at, null);
});

test("a synthetic entry cannot be promoted by a later live sell", async () => {
  const run = runner();
  await run(input);
  const l = live();
  const later = l.advance();
  const rows = await l.run({
    ...input,
    at: later,
    market: { ...market, price: 2.2 },
    sol: { ...input.sol, solObservedAt: later },
  });
  assert.equal(rows[0].exit_evidence.verified, true);
  assert.equal(rows[0].entry_evidence.verified, false);
  assert.equal(rows[0].is_synthetic_quote, true);
  assert.equal((await verifiedClosed(query, new Date(0))).length, 0);
});

test("book capacity, pause and a second lock respect independent exposures", async () => {
  const run = runner();
  for (let i = 0; i < 3; i++) {
    const m = "tok" + i;
    await run({
      ...input,
      candidate: { ...candidate, mint: m },
      market: { ...market, mint: m },
      risk: { ...risk, mint: m },
      review: { action: "VETO" },
    });
  }
  assert.deepEqual(opens(await run(input)), ["A", "C", "I"]);
  assert.deepEqual(await createResearchRunner({ query, paused: () => true })(input), []);
});

const vaultRisk = {
  ...risk,
  markets: [{ pubkey: "pool", market: { baseVault: "vault1", quoteVault: "vault2" } }],
  topHolders: [{ owner: "pool", pct: 50 }, { address: "vault1", pct: 10 }, ...risk.topHolders],
};
test("known LP addresses and owners excluded, rerank real wallets, unknown ownership fails closed", () => {
  for (const key of ["pool", "vault1", "vault2"]) assert.ok(poolAddressSet(vaultRisk).has(key));
  assert.deepEqual(ownershipTop10(vaultRisk), { pct: 20, source: "rugcheck_ex_pool" });
  assert.equal(gate(market, vaultRisk), 100);
  const few = { ...vaultRisk, topHolders: vaultRisk.topHolders.slice(0, 10) };
  assert.equal(gate(market, few), "Ownership risk or unknown");
  assert.equal(gate(market, { ...few, gmgnTop10Rate: 0.25 }), 100);
  assert.equal(gate(market, { ...few, gmgnTop10Rate: 0 }), "Ownership risk or unknown");
  assert.equal(gate(market, { ...few, gmgnTop10Rate: 0.52 }), "Ownership risk or unknown");
  assert.equal(
    gate(market, { ...vaultRisk, topHolders: [...vaultRisk.topHolders, { owner: "user1", pct: 30 }] }),
    "Ownership risk or unknown",
  );
  assert.equal(
    gate(market, { ...vaultRisk, markets: [], gmgnTop10Rate: 0.2 }),
    "Ownership risk or unknown",
  );
});

test("RugCheck and optional GMGN start together, wrong mint never used", async (t) => {
  const prior = process.env.GMGN_API_KEY, priorCap=process.env.KEEL_AGENT_GMGN_DAILY_CAP;
  process.env.GMGN_API_KEY = "fixture";
  process.env.KEEL_AGENT_GMGN_DAILY_CAP="3";
  t.after(() => {
    if (prior === undefined) delete process.env.GMGN_API_KEY;
    else process.env.GMGN_API_KEY = prior;
    if(priorCap==null)delete process.env.KEEL_AGENT_GMGN_DAILY_CAP;else process.env.KEEL_AGENT_GMGN_DAILY_CAP=priorCap;
  });
  let resolve,
    address = mint,
    calls = 0;
  const wait = new Promise((r) => (resolve = r));
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    if (url.includes("rugcheck")) {
      await wait;
      return Response.json(vaultRisk);
    }
    return Response.json({ code: 0, data: { data: { address, stat: { top_10_holder_rate: "0.24" } } } });
  });
  const query=async sql=>sql.includes("INSERT INTO provider_daily_admissions")?[{admitted:1}]:[];
  const promise = providers(() => {},null,query).safety(mint);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls, 2);
  resolve();
  assert.equal((await promise).gmgnTop10Rate, 0.24);
  address = "wrong";
  assert.equal((await providers(() => {},null,query).safety(mint)).gmgnTop10Rate, null);
});

async function checkQuote(primary, secondary, cached) {
  const { log } = await cycle(
    {},
    at,
    async () => ({ rows: [{ ...candidate, firstSeen: at }] }),
    () => ({
      quotes: async () => (primary ? { [mint]: primary } : {}),
      secondary,
      cached,
      safety: async () => vaultRisk,
      think: async () => ({ action: "SUPPORT", reason: "support" }),
    }),
  );
  return log[0];
}
test("live before DB, never overwrite real fields or hit cache on success", async () => {
  let dbCalls = 0;
  const event = await checkQuote(
    { ...market, change: NaN },
    async () => ({ ...market, price: 999 }),
    async () => {
      dbCalls++;
      return [];
    },
  );
  assert.equal(dbCalls, 0);
  assert.equal(event.kind, "Open");
  assert.equal(event.facts.field_sources.change, "geckoterminal");
  assert.equal(event.facts.price, 1);
  assert.equal(event.facts.ownershipTop10, 20);
  assert.equal(event.facts.ownershipSource, "rugcheck_ex_pool");
});
test("NO_PAIR, 429, freshest bounded cached row, true zero depth and old pools", async () => {
  const event = await checkQuote(
    null,
    async () => {
      throw Error("HTTP 429");
    },
    async () => [
      { ...market, origin: "tokens", ms: at - 40000 },
      { mint, origin: "diamond_market_samples", liq: 0, ms: at - 15000 },
      { mint, origin: "tokens", liq: 90000, ms: at + 1 },
    ],
  );
  assert.equal(event.reason, "Thin liquidity");
  assert.equal(event.facts.cache_age_sec, 40);
  assert.equal(event.facts.field_sources.liq, "diamond_market_samples");
  assert.equal(event.facts.secondary_error, "RATE_LIMIT");
  const old = await checkQuote(
    null,
    async () => null,
    async () => [{ mint, pair:"verified", age: 1500, ms: at - 1000, origin: "tokens" }],
  );
  assert.equal(old.reason, "Incomplete quote");
  assert.ok(old.facts.missing_fields.includes("age"));
  assert.ok(old.facts.missing_fields.includes("change"));
});
test("stale or mismatched cache and wrong live pool cannot repair missing change", async () => {
  const event = await checkQuote(
    { ...market, pair: "one", change: null },
    async () => ({ ...market, pair: "two" }),
    async () => [
      { ...market, ms: at - 120001 },
      { ...market, mint: "other", ms: at },
    ],
  );
  assert.equal(event.reason, "Incomplete quote");
  assert.equal(event.facts.used_cache, false);
  assert.deepEqual(event.facts.missing_fields, ["change"]);
});
test("batch SQL uses separate GMGN timestamp and latest Diamond sample", async () => {
  await db.exec(`create table tokens(mint text primary key,last_checked_at timestamptz,last_price_usd float8,
 last_mcap_usd float8,last_liq_usd float8,last_vol_h1 float8,last_buys_m5 int,last_sells_m5 int,
 last_price_change_h1 float8,pair_created_at timestamptz,gmgn_at timestamptz,gmgn jsonb);
 create table diamond_market_samples(mint text, observed_at timestamptz,price float8,mc float8,liq float8,
 vol60 float8,buys int,sells int)`);
  await query(`insert into tokens values ($1,$2,1,12345,5,5000,12,10,10,$3,$4,'{"change5m":5}')`, [
    mint,
    new Date(at - 30000),
    new Date(at - 1800000),
    new Date(at - 121000),
  ]);
  await query("insert into diamond_market_samples values ($1,$2,1,12345,0,5000,12,11)", [
    mint,
    new Date(at - 5000),
  ]);
  const api = { cached: providers(() => {}, null, query).cached };
  const read = async () => (await candidateQuotes([candidate], {}, {}, api, at)).get(mint);
  const result = await read();
  assert.equal(result.age, undefined); // Mint-only DB age cannot verify a pool.
  assert.equal(result.liq, 0);
  assert.deepEqual(result.missing_fields, ["age", "change"]);
  await query("update tokens set gmgn_at=$1", [new Date(at - 20000)]);
  assert.equal((await read()).change, 5);
});

test("PumpSwap liquidity accounts, AMM/locker metadata, and protocol owners are excluded", () => {
  const r = {
    ...risk,
    markets: [{ liquidityA: "a", liquidityB: "b", liquidityAAccount: { owner: "authority" } }],
    knownAccounts: { pool: { type: "AMM" }, locker: { type: "LOCKER" }, whale: { type: "WALLET" } },
    topHolders: [
      { address: "a", pct: 48 },
      { owner: "authority", pct: 4 },
      { owner: "pool", pct: 3 },
      { owner: "5YxQFdt3Tr9zJLvkFccqXVUwhdTWJQc1fFg2YPbxvxeD", pct: 1 },
      ...risk.topHolders,
    ],
  };
  assert.equal(ownershipTop10(r).pct, 20);
  assert.ok(!poolAddressSet(r).has("whale"));
  assert.ok(poolAddressSet(r).has("locker"));
});
test("Gecko missing-change repair requires matching base mint and pool, no FDV substitution", async (t) => {
  const pool = {
    relationships: { base_token: { data: { id: "solana_" + mint } } },
    attributes: {
      address: "pair",
      reserve_in_usd: "15000",
      price_change_percentage: { m5: "2" },
      fdv_usd: "100000",
    },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [pool] }));
  const api = providers(() => {});
  assert.equal(await api.secondary(mint, "other"), null);
  const result = await api.secondary(mint, "pair");
  assert.equal(result.change, "2");
  assert.equal(result.mc, undefined);
});

import { linkDelayedOutcomes } from "../src/lib/research/episode-store.mjs";
import { rejectedOutcomes } from "../scripts/agent-lab/outcomes.mjs";
test("6D.1 joins by exact rejection and never attaches to a fill or later lock", async () => {
  const rows = await runner()({
    ...input,
    candidate: { ...candidate, attempt: 4 },
    market: { ...market, liq: 15200, buys: 13 },
  });
  const report = rejectedOutcomes({
    asOf: at,
    episodes: [
      {
        ...candidate,
        pool: "pool",
        recorded: [{ kind: "Expired", at, reason: "Score 80 below entry", pair: "pool", price: 1 }],
      },
    ],
  });
  const linked = linkDelayedOutcomes(
    [...rows, { ...rows[0], lock_id: "99" }, { ...rows[0], rejection_at: new Date(at + 1) }],
    report,
  );
  assert.equal(linked[0].delayed_outcomes[10080].status, "pending");
  assert.equal(linked.find((x) => x.portfolio === "C").delayed_outcomes, null);
  assert.equal(linked.at(-1).delayed_outcomes, null);
  assert.equal(linked.at(-2).delayed_outcomes, null);
});
