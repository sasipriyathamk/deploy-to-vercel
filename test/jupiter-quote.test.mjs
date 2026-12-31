import { test } from "node:test";
import assert from "node:assert/strict";
import { createJupiterQuotes } from "../src/lib/research/jupiter-quote.mjs";

const sol = "So11111111111111111111111111111111111111112";
const mint = "JBfA7XS64uQ2dxY2MqMCCFSgsyoAnwBtPkFnSZ8Bpump";
const input = { mint, decimals: 6, solUsdMicros: 100_000_000, solObservedAt: 100_000 };
const good =
  (out, changes = {}, headers = {}) =>
  (request) =>
    Response.json(
      {
        ...request,
        inAmount: request.amount,
        outAmount: out,
        otherAmountThreshold: String((BigInt(out) * 99n) / 100n),
        routePlan: [{ swapInfo: { ammKey: "pool" } }],
        priceImpactPct: "0.005",
        contextSlot: 123,
        ...changes,
      },
      { headers },
    );
const buy = good("500000000");
const sell = good("247500000");
const noRoute = () => Response.json({ errorCode: "COULD_NOT_FIND_ANY_ROUTE" }, { status: 400 });
function setup(steps, options = {}) {
  let time = input.solObservedAt;
  const requests = [];
  const quote = createJupiterQuotes({
    now: () => time,
    apiKey: "",
    ...options,
    fetchImpl: async (url, opts) => {
      const u = new URL(url);
      const params = Object.fromEntries(u.searchParams);
      requests.push({ params, opts, endpoint: u.origin + u.pathname });
      return steps.shift()(params, opts);
    },
  });
  return {
    quote,
    requests,
    advance: (ms) => {
      time += ms;
    },
  };
}

test("fixed $25 ExactIn using SOL, then all quoted tokens back to SOL", async () => {
  const { quote, requests } = setup([buy, sell], { apiKey: " fixture-key ",reserveKeyed:async()=>true });
  const result = await quote(input);
  assert.equal(result.quality, "Verified quote");
  assert.deepEqual(
    requests.map((r) => r.params),
    [
      { inputMint: sol, outputMint: mint, amount: "250000000", swapMode: "ExactIn", slippageBps: "100" },
      { inputMint: mint, outputMint: sol, amount: "500000000", swapMode: "ExactIn", slippageBps: "100" },
    ],
  );
  for (const r of requests) {
    assert.equal(r.endpoint, "https://api.jup.ag/swap/v1/quote");
    assert.equal(r.opts.cache, "no-store");
    assert.equal(r.opts.headers["x-api-key"], "fixture-key");
    assert.equal(r.opts.redirect, "error");
  }
  assert.ok(!JSON.stringify(result).includes("fixture-key"));
  assert.equal(result.effectiveBuyPriceUsd, 0.05);
  assert.equal(result.effectiveSellPriceUsd, 0.0495);
  assert.equal(result.roundTripImpactPct, 1);
  assert.equal(result.buy.impactBps, 50);
  assert.equal(result.sell.minimumOut, "245025000");
});

test("lamport rounding stays under budget and raw u64 tokens retain precision", async () => {
  const tokens = "9007199254740993";
  const { quote, requests } = setup([good(tokens), good("166666666")]);
  await quote({ ...input, solUsdMicros: 150_000_000 });
  assert.equal(requests[0].params.amount, "166666666");
  assert.equal(requests[1].params.amount, tokens);
  assert.deepEqual(requests[0].opts.headers, {});
});

for (const [description, steps, quality] of [
  ["200 bps inclusive", [buy, good("245000000")], "Verified quote"],
  ["round trip over limit", [buy, good("244999999")], "Excessive impact"],
  ["buy over limit", [good("500", { priceImpactPct: "0.03" }), sell], "Excessive impact"],
  ["reverse over limit", [buy, good("247500000", { priceImpactPct: "0.03" })], "Excessive impact"],
  ["no buy", [noRoute], "Missing buy route"],
  ["empty plan", [good("100", { routePlan: [] })], "Missing buy route"],
  ["zero buy", [good("0")], "Missing buy route"],
  ["no reverse", [buy, noRoute], "Missing reverse route"],
  ["zero reverse", [buy, good("0")], "Missing reverse route"],
  ["cached buy", [good("500", {}, { age: "11" })], "Stale quote"],
  ["malformed JSON", [() => new Response("bad")], "Provider unavailable"],
  ["wrong mint", [good("500", { outputMint: sol })], "Provider unavailable"],
  ["wrong sell size", [buy, good("500", { inAmount: "3" })], "Provider unavailable"],
  ["invalid threshold", [good("500", { otherAmountThreshold: "501" })], "Provider unavailable"],
  ["malformed impact", [good("500", { priceImpactPct: "NaN" })], "Provider unavailable"],
  ["provider auth error", [() => new Response("", { status: 401 })], "Provider unavailable"],
]) {
  test(description, async () => {
    const count = steps.length;
    const { quote, requests } = setup(steps);
    assert.equal((await quote(input)).quality, quality);
    assert.equal(requests.length, count);
  });
}

test("freshness checked before buy and again after sell", async () => {
  const { quote, requests, advance } = setup([
    buy,
    (params) => {
      advance(200);
      return sell(params);
    },
  ]);
  for (const solObservedAt of [89999, 100001])
    assert.equal((await quote({ ...input, solObservedAt })).quality, "Stale quote");
  assert.equal(requests.length, 0);
  assert.equal((await quote({ ...input, solObservedAt: 90100 })).quality, "Stale quote");
});

test("429 cools down both directions, retries start with a fresh buy", async () => {
  const { quote, requests, advance } = setup([
    buy,
    () =>
      new Response("", {
        status: 429,
        headers: { "retry-after": "3" },
      }),
    buy,
    sell,
  ]);
  const failed = await quote(input);
  assert.equal(failed.quality, "Provider unavailable");
  assert.equal(failed.retryAt, 103000);
  assert.equal(failed.httpStatus, 429);
  assert.equal((await quote({ ...input, mode: "exit", tokens: "100" })).reason, "cooldown");
  assert.equal(requests.length, 2);
  advance(3000);
  assert.equal((await quote(input)).quality, "Verified quote");
  assert.equal(requests[2].params.inputMint, sol);
});

test("timeout aborts even a hung response body", async () => {
  const { quote, requests } = setup(
    [
      () => ({
        status: 200,
        json: () => new Promise(() => {}),
      }),
    ],
    { timeoutMs: 10 },
  );
  const result = await quote(input);
  assert.equal(result.quality, "Provider unavailable");
  assert.equal(result.reason, "timeout");
  assert.ok(result.retryable && requests[0].opts.signal.aborted);
});

test("mark and exit require a confirmed loss of the sell route", async () => {
  const { quote, requests } = setup([
    noRoute,
    good("0"),
    () => new Response("", { status: 503 }),
    () => {
      throw Error("secret");
    },
    sell,
  ]);
  const position = { ...input, mode: "mark", tokens: "500000000" };
  assert.equal((await quote(position)).quality, "Exit route disappeared");
  assert.equal((await quote({ ...position, mode: "exit" })).quality, "Exit route disappeared");
  for (let i = 0; i < 2; i++) {
    const result = await quote(position);
    assert.equal(result.quality, "Provider unavailable");
    assert.ok(result.retryable);
    assert.ok(!JSON.stringify(result).includes("secret"));
  }
  const result = await quote(position);
  assert.equal(result.quality, "Verified quote");
  assert.equal(result.roundTripImpactPct, null);
  assert.equal(result.effectiveSellPriceUsd, 0.0495);
  assert.ok(requests.every((r) => r.params.amount === position.tokens && r.params.outputMint === sol));
});

test("invalid inputs cannot issue a quote", async () => {
  const { quote, requests } = setup([]);
  for (const invalid of [
    { mint: sol },
    { mint: "bad" },
    { decimals: -1 },
    { mode: "exit", tokens: "0" },
    { mode: "swap" },
  ])
    await assert.rejects(quote({ ...input, ...invalid }), TypeError);
  assert.equal((await quote({ ...input, solUsdMicros: 0 })).reason, "missing_sol_price");
  assert.equal(requests.length, 0);
});

test("a cached response with an old server date cannot be a fill", async () => {
  const { quote } = setup([good("500", {}, { date: new Date(80000).toUTCString() })]);
  assert.equal((await quote(input)).quality, "Stale quote");
});

test("unexpected slippage or degraded minimum output invalidates a quote", async () => {
  for (const changes of [{ slippageBps: 200 }, { otherAmountThreshold: "100" }]) {
    const { quote } = setup([good("500", changes)]);
    assert.equal((await quote(input)).quality, "Provider unavailable");
  }
});

test("HTTP date and missing retry-after both suppress further calls", async () => {
  for (const headers of [{ "retry-after": new Date(160000).toUTCString() }, {}]) {
    const { quote, requests } = setup([() => new Response(null, { status: 429, headers })]);
    assert.equal((await quote(input)).retryAt, 160000);
    assert.equal((await quote(input)).reason, "cooldown");
    assert.equal(requests.length, 1);
  }
});

test("research quote never attaches configured key without durable admission",async()=>{
  const {quote,requests}=setup([buy,sell],{apiKey:"unknown-tier",reserveKeyed:async()=>false});
  const result=await quote(input);
  assert.equal(result.quality,"Verified quote");
  assert.equal(requests.length,2);
  for(const r of requests)assert.equal(r.opts.headers["x-api-key"],undefined);
});
