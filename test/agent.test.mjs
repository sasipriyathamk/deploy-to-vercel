import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { cycle, seal } from "../src/lib/engine.mjs";
import { gate, mark, initial } from "../src/lib/rules.mjs";
import { providers } from "../src/lib/providers.mjs";
import { run } from "../src/lib/store.mjs";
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
    reason: "flow",
    risk: "depth",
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
test("cap, outage and veto prevent entry", async () => {
  for (const value of [null, { allow: false, reason: "weak" }]) {
    const { state } = await cycle({}, now, [], () => ({
      ...mock(),
      think: async () => value,
    }));
    assert.equal(state.open.length, 0);
  }
  const s = {
    ...initial(),
    used: 12,
    day: new Date(now).toISOString().slice(0, 10),
  };
  assert.equal((await cycle(s, now, [], mock)).state.open.length, 0);
});
test("AI fallback rejects bad JSON and handles throttling", async (t) => {
  const old = { ...process.env };
  Object.assign(process.env, {
    ...old,
    AI_GATEWAY_API_KEY: "fixture",
    GROQ_API_KEY: "fixture",
    OPENROUTER_API_KEY: "fixture",
  });
  try {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return calls === 1
        ? new Response("", { status: 429 })
        : Response.json({
            choices: [
              {
                message: {
                  content:
                    calls === 2
                      ? "bad"
                      : JSON.stringify({
                          allow: false,
                          reason: "flow",
                          risk: "low",
                        }),
                },
              },
            ],
          });
    });
    const errors = [];
    const result = await providers((e) => errors.push(e)).think(q);
    assert.equal(result.allow, false);
    assert.deepEqual(errors, ["Gateway", "Groq"]);
  } finally {
    for (const k of [
      "AI_GATEWAY_API_KEY",
      "GROQ_API_KEY",
      "OPENROUTER_API_KEY",
    ])
      if (old[k]) process.env[k] = old[k];
      else delete process.env[k];
  }
});
test("additive schema, atomic journal and lease replay protection", async () => {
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
    assert.equal(
      (await query("select decisions from keel_cycles"))[0].decisions[0].kind,
      "Open",
    );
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
test("only six opportunities reserve retries and the fourth attempt expires", async () => {
  const list = Array.from({ length: 18 }, (_, i) => ({
    mint: mint + i,
    wallets: 0,
  }));
  const run = () => ({
    ...mock(),
    discover: async () => list,
    quotes: async () => ({}),
  });
  let { state } = await cycle({}, now, [], run);
  assert.equal(state.waiting.length, 6);
  for (let n = 1; n < 4; n++)
    ({ state } = await cycle(state, now + n * 610000, [], () => ({
      ...run(),
      discover: async () => [],
    })));
  assert.equal(state.waiting.length, 0);
  assert.equal(state.scan[0].facts.attempt, 4);
});
