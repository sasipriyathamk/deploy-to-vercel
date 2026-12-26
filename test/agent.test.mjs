import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { cycle, seal } from "../src/lib/engine.mjs";
import { gate, mark, initial } from "../src/lib/rules.mjs";
import {
  providers,
  pairs,
  replaceDeadCurvePairs,
  parseReviewResponse,
} from "../src/lib/providers.mjs";
import { run, loadHistory } from "../src/lib/store.mjs";
const mint = "A".repeat(44),
  now = Date.now();
const q = {
  mint,
  symbol: "TEST",
  price: 1,
  mc: 11000,
  liq: 25000,
  buys: 20,
  sells: 10,
  change: 5,
  hour: 30,
  volume: 19000,
  age: 60,
};
const risk = {
  mint,
  rugged: false,
  token: { mintAuthority: null, freezeAuthority: null },
  score_normalised: 5,
  creator: "known",
  topHolders: Array(10).fill({ pct: 2 }),
};
const mock = () => ({
  discover: async () => [{ mint, wallets: 0 }],
  quotes: async () => ({ [mint]: q }),
  safety: async () => risk,
  think: async () => ({
    allow: true,
    reason: "Strong 5m buy flow and $25K liquidity",
    risk: "Exit if liquidity drops below $12K",
    model: "fixture",
  }),
});
test("boundaries, missing data, concentration and wallet path", () => {
  assert.equal(gate(q, risk), 100);
  assert.equal(gate({ ...q, mc: 600000 }, risk), 100);
  for (const mc of [10999, 600001, NaN])
    assert.equal(typeof gate({ ...q, mc }, risk), "string");
  for (const change of [
    { creator: null },
    { graphInsidersDetected: 100 },
    { token: {} },
    { rugged: true },
    { score_normalised: 70 },
  ])
    assert.equal(typeof gate(q, { ...risk, ...change }), "string");
  const weak = { ...q, liq: 14000, volume: 6000 };
  assert.equal(gate({ ...weak, wallets: 2 }, risk), 80);
  assert.equal(typeof gate(weak, risk), "string");
});
test("record before entry, skip duplicate, position-only check and exit", async () => {
  const { state, log } = await cycle({}, now, [], mock);
  assert.equal(seal(log[0].snapshot), state.open[0].digest);
  const next = await cycle(state, now + 610000, [], mock);
  assert.equal(next.state.open.length, 1);
  const stop = await cycle(state, now + 120000, [], () => ({
    ...mock(),
    quotes: async () => ({ [mint]: { ...q, price: 0.7 } }),
  }));
  assert.equal(stop.state.closed[0].exit, "Stop loss");
  assert.ok(stop.state.net < -7.5);
  assert.equal(stop.state.open.length, 0);
  assert.equal(stop.state.used, state.used);
  const a = state.open[0];
  assert.equal(mark(a, null, now).stale, true);
  assert.equal(mark({ ...a, peak: 1.6 }, q, now).exit, "Trailing stop");
  assert.equal(mark(a, { ...q, price: 2, mc: 22000 }, now).hit2x, now);
  assert.equal(mark(a, q, now + 21600000).exit, "Time limit");
});
test("cap, outage and veto prevent entry and failed model does not burn cap", async () => {
  const failed = await cycle({}, now, [], () => ({
    ...mock(),
    think: async () => null,
  }));
  assert.equal(failed.state.open.length, 0);
  assert.equal(failed.state.used, 0);

  const vetoed = await cycle({}, now, [], () => ({
    ...mock(),
    think: async () => ({
      allow: false,
      reason: "Overextended 1h move with slowing buy flow",
      risk: "Invalidate if 5m buys exceed 2x sells",
      model: "fixture",
    }),
  }));
  assert.equal(vetoed.state.open.length, 0);
  assert.equal(vetoed.state.used, 1);

  const s = {
    ...initial(),
    used: 12,
    day: new Date(now).toISOString().slice(0, 10),
  };
  assert.equal((await cycle(s, now, [], mock)).state.open.length, 0);
});
test("AI fallback uses KEEL_AI_API_KEY, rejects bad JSON/placeholders, logs usage", async (t) => {
  const old = { ...process.env };
  delete process.env.VERCEL_OIDC_TOKEN;
  delete process.env.VERCEL;
  Object.assign(process.env, {
    AI_GATEWAY_API_KEY: "stale-should-be-ignored",
    KEEL_AI_API_KEY: "fixture-keel",
    GROQ_API_KEY: "fixture-groq",
    OPENROUTER_API_KEY: "fixture-or",
  });
  try {
    let calls = 0;
    const authHeaders = [];
    t.mock.method(globalThis, "fetch", async (_url, opts) => {
      calls++;
      authHeaders.push(opts?.headers?.authorization);
      if (calls === 1) return new Response("", { status: 429 });
      if (calls === 2) {
        // Placeholder risk text must be rejected
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  allow: false,
                  reason: "Strong liquidity and balanced flow",
                  risk: "invalidation",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        });
      }
      return Response.json({
        choices: [
          {
            message: {
              content:
                "```json\n" +
                JSON.stringify({
                  allow: false,
                  reason: "Weak 5m buy-to-sell ratio at current cap",
                  risk: "Invalidate if 5m buys exceed 2x sells above $30K liq",
                }) +
                "\n```",
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 30 },
      });
    });
    const errors = [];
    const logged = [];
    const result = await providers(
      (e) => errors.push(e),
      (entry) => logged.push(entry),
    ).think({ ...q, score: 90, rug: 5 });
    assert.equal(result.allow, false);
    assert.equal(authHeaders[0], "Bearer fixture-keel");
    assert.deepEqual(errors, ["Gateway", "Groq"]);
    assert.equal(logged.length, 3);
    assert.equal(logged[0].ok, false);
    assert.equal(logged[1].ok, false);
    assert.equal(logged[2].ok, true);
    assert.equal(logged[2].feature, "agent_review");
    assert.throws(() =>
      parseReviewResponse(
        JSON.stringify({
          allow: true,
          reason: "Good setup with solid flow",
          risk: "invalidation",
        }),
      ),
    );
  } finally {
    for (const k of [
      "VERCEL_OIDC_TOKEN",
      "VERCEL",
      "AI_GATEWAY_API_KEY",
      "KEEL_AI_API_KEY",
      "GROQ_API_KEY",
      "OPENROUTER_API_KEY",
    ])
      if (old[k]) process.env[k] = old[k];
      else delete process.env[k];
  }
});
test("dead-curve pairs on graduated tokens fall back to /latest/dex/tokens non-curve pool", async (t) => {
  const deadCurve = {
    chainId: "solana",
    dexId: "pumpfun",
    baseToken: { address: mint, symbol: "GRAD" },
    priceUsd: "0.0000227",
    marketCap: 22700,
    pairCreatedAt: now - 3600000,
  };
  const realPool = {
    chainId: "solana",
    dexId: "pumpswap",
    baseToken: { address: mint, symbol: "GRAD" },
    priceUsd: "0.0000268",
    marketCap: 26800,
    liquidity: { usd: 19700 },
    volume: { h1: 18000 },
    txns: { m5: { buys: 25, sells: 10 } },
    priceChange: { m5: 4, h1: 22 },
    pairCreatedAt: now - 3600000,
  };
  const replaced = replaceDeadCurvePairs([mint], [deadCurve], [deadCurve, realPool]);
  const parsed = pairs(replaced);
  assert.equal(parsed[mint].mc, 26800);
  assert.equal(parsed[mint].liq, 19700);
  assert.equal(parsed[mint].dexId, "pumpswap");

  // Also test full providers().quotes() fallback path
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(String(url));
    if (String(url).includes("/tokens/v1/solana/")) {
      return Response.json([deadCurve]);
    }
    return Response.json({ pairs: [deadCurve, realPool] });
  });
  const got = await providers(() => {}).quotes([mint]);
  assert.equal(got[mint].mc, 26800);
  assert.equal(got[mint].liq, 19700);
  assert.ok(urls.some((u) => u.includes("/latest/dex/tokens/")));
});
test("discovery health warnings do not carry into subsequent position check cycles", async () => {
  const brokenDiscovery = () => ({
    ...mock(),
    discover: async () => {
      throw Error("HTTP 503");
    },
  });
  const first = await cycle({}, now, [], brokenDiscovery);
  assert.ok(first.state.issues.some((x) => x.includes("Discovery")));
  const posCheck = await cycle(first.state, now + 120000, [], mock);
  assert.equal(posCheck.state.mode, "Position check");
  assert.deepEqual(posCheck.state.issues, []);
});
test("additive schema, atomic journal, history paging and lease replay protection", async () => {
  const db = new PGlite();
  try {
    const sql = readFileSync("db/migrations/0073_agent.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const query = async (q, args) => (await db.query(q, args)).rows;
    const simulate = (s, n, w) => cycle(s, n, w, mock);
    const results = await Promise.all([
      run(query, simulate),
      run(query, simulate),
    ]);
    assert.equal(results.filter((x) => x.skipped).length, 1);
    const hist = await loadHistory(query, { type: "events", limit: 10, offset: 0 });
    assert.equal(hist.total, 1);
    assert.equal(hist.items[0].kind, "Open");
  } finally {
    await db.close();
  }
});
test("waiting quotes are refreshed without carrying previous wallet votes", async () => {
  const weak = () => ({
    ...mock(),
    discover: async () => [{ mint, wallets: 2 }],
    quotes: async () => ({ [mint]: { ...q, liq: 8000 } }),
  });
  const { state } = await cycle({}, now, [], weak);
  assert.equal(state.scan[0].reason, "Thin liquidity");
  assert.equal(state.waiting.length, 1);
  const again = await cycle(state, now + 610000, [], () => ({
    ...mock(),
    discover: async () => [],
  }));
  assert.equal(again.state.scan[0].kind, "Open");
  assert.equal(again.state.scan[0].facts.origin, "Wallet buy");
  assert.equal(again.state.scan[0].facts.wallets, 0);
  assert.equal(again.state.open[0].liq, 25000);
  assert.equal(again.state.waiting.length, 0);
});
test("hopeless Below entry band and Incomplete quote do not reserve retry slots; eligible waits cap at 6 and expire on attempt 4", async () => {
  // Hopeless tokens must not reserve retry slots
  const mints = Array.from({ length: 18 }, (_, i) =>
    ("B".repeat(42) + String(i).padStart(2, "0")).slice(0, 44),
  );
  const hopeless = await cycle({}, now, [], () => ({
    ...mock(),
    discover: async () => mints.map((m) => ({ mint: m, wallets: 0 })),
    quotes: async () => ({
      [mints[0]]: { ...q, mint: mints[0], mc: 2000 }, // Below entry band
    }),
  }));
  assert.equal(hopeless.state.waiting.length, 0);

  // Eligible waits (e.g. Thin liquidity) reserve at most 6 slots and expire on attempt 4
  const thinQuotes = Object.fromEntries(
    mints.map((m) => [m, { ...q, mint: m, liq: 8000 }]),
  );
  const runThin = () => ({
    ...mock(),
    discover: async () => mints.map((m) => ({ mint: m, wallets: 0 })),
    quotes: async () => thinQuotes,
  });
  let { state } = await cycle({}, now, [], runThin);
  assert.equal(state.waiting.length, 6);
  for (let n = 1; n < 4; n++)
    ({ state } = await cycle(state, now + n * 610000, [], () => ({
      ...runThin(),
      discover: async () => [],
    })));
  assert.equal(state.waiting.length, 0);
  assert.equal(state.scan[0].facts.attempt, 4);
});
