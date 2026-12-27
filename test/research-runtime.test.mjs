import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { cycle } from "../src/lib/engine.mjs";
import { run } from "../src/lib/store.mjs";
import { evaluateResearch } from "../src/lib/research/evaluation.mjs";
import { researchStatus, guardedResearch, DAILY_BYTES } from "../src/lib/research/runtime.mjs";
import { researchTick, scheduleResearch } from "../src/lib/research/scheduler.mjs";
import { settleDelayed } from "../src/lib/research/delayed.mjs";

const db = new PGlite();
const query = async (s, p = []) => (await db.query(s, p)).rows;
const at = 1798266000000;
const mint = "JBfA7XS64uQ2dxY2MqMCCFSgsyoAnwBtPkFnSZ8Bpump";
const c = { mint, lockId: String(at * 1000), source: "tracked", firstSeen: at, attempt: 1, wallets: 2 };
const q = {
  mint,
  pair: "pool",
  price: 1,
  mc: 30000,
  liq: 22000,
  age: 25,
  volume: 19000,
  change: 5,
  hour: 20,
  buys: 24,
  sells: 10,
};
const risk = {
  mint,
  creator: "creator",
  rugged: false,
  score_normalised: 5,
  token: { mintAuthority: null, freezeAuthority: null },
  topHolders: Array.from({ length: 10 }, () => ({ pct: 2 })),
};
const mock =
  (market = q) =>
  () => ({
    quotes: async () => ({ [mint]: market }),
    safety: async () => risk,
    think: async () => ({ action: "SUPPORT", reason: "ok", risk: "loss" }),
  });
const read = (name) => readFileSync("db/migrations/" + name + ".sql", "utf8");
before(async () => {
  await db.exec(`create table conf80_locks(mint text,locked_at timestamptz,symbol text,last_updated_at timestamptz,gain_pct float8);
 create table tokens(mint text,decimals int);`);
  for (const migration of [
    "0073_agent",
    "0074_agent_intake",
    "0076_keel_research_episodes",
    "0077_keel_research_runtime",
    "0077_keel_research_runtime",
    "0078_keel_research_memory",
  ])
    await db.exec(read(migration));
});
beforeEach(async () => {
  await db.exec(`truncate keel_research_episodes,keel_research_delayed,keel_research_daily,keel_candidates,keel_cycles,tokens;
 update keel_agent set state='{}',last_start=null,lease_until=null,owner=null;
 update keel_research_control set paused=false,owner=null,last_cycle=null,last_error=null,lease_until=null`);
});
after(() => db.close());
const guard = (work, options = {}) =>
  guardedResearch({
    enabled: true,
    id: randomUUID(),
    connect: () => query,
    now: () => at,
    work,
    ...options,
  });
const status = () => researchStatus(query, true, at);

test("5m exact discovery boundary and standard retries with a strict 90-minute ceiling", async () => {
  const batch = async () => ({ rows: [c] });
  for (const [delta, mode] of [
    [299999, "Position check"],
    [300000, "Discovery"],
  ]) {
    const { state } = await cycle({ discovery: at }, at + delta, batch, mock());
    assert.equal(state.mode, mode);
  }
  for (const [attempt, age, retry] of [
    [3, 5099999, true],
    [4, 1200000, false],
    [1, 5100000, false],
  ]) {
    const { log } = await cycle(
      {},
      at + age,
      async () => ({ rows: [{ ...c, attempt }] }),
      mock({ ...q, liq: 5000 }),
    );
    assert.equal(log[0].retry, retry);
    assert.equal(log[0].nextCheck, retry ? at + age + 300000 : undefined);
  }
});
test("DB retry agrees with engine, deferred work cannot run before commit or mutate journal", async () => {
  let deferred;
  await query(
    "insert into keel_candidates(mint,lock_id,locked_at,status,source) values ($1,$2,$3,'Queued','tracked')",
    [mint, c.lockId, new Date(at)],
  );
  const result = await run(
    query,
    () => cycle({}, at, async () => ({ rows: [c] }), mock({ ...q, liq: 10 })),
    (frame) =>
      scheduleResearch(frame, {
        enabled: true,
        defer: (task) => {
          deferred = task;
        },
        connect: () => query,
        worker: async (f) => {
          f.log[0].reason = "mutated";
          throw Error("failure");
        },
      }),
  );
  assert.equal(result.decisions, 1);
  const [candidate] = await query("select next_check from keel_candidates");
  assert.equal(+candidate.next_check, at + 300000);
  const [primary] = await query("select state from keel_agent");
  await deferred();
  assert.deepEqual((await query("select state from keel_agent"))[0].state, primary.state);
  assert.equal((await status()).last_error, "worker_error");
});
test("failed Primary commit never schedules a worker, missing Research schema is isolated", async () => {
  let count = 0;
  await assert.rejects(
    run(
      async () => (++count === 1 ? [{ state: {} }] : []),
      async () => ({ state: {}, log: [] }),
      () => assert.fail(),
    ),
  );
  assert.equal(
    await guard(async () => assert.fail(), {
      connect: () => async () => {
        throw Error("no table");
      },
    }),
    "unavailable",
  );
  assert.equal(
    (
      await researchStatus(async () => {
        throw Error();
      }, true)
    ).status,
    "Unavailable",
  );
});
test("disabled and DB pause do no work, resume and idempotency", async () => {
  const id = randomUUID();
  let called = 0;
  const work = async () => {
    called++;
  };
  assert.equal(await guard(work, { enabled: false, connect: () => assert.fail() }), "disabled");
  await db.exec("update keel_research_control set paused=true");
  assert.equal((await status()).status, "Paused");
  assert.equal(await guard(work), "skipped");
  await db.exec("update keel_research_control set paused=false");
  assert.equal(await guard(work, { id }), "ok");
  assert.equal(await guard(work, { id }), "skipped");
  assert.equal(called, 1);
});
test("hung work returns within timeout and cannot issue late writes", async () => {
  let late;
  assert.equal(
    await guard(
      async ({ query }) => {
        late = query;
        await new Promise(() => {});
      },
      { timeoutMs: 60 },
    ),
    "timeout",
  );
  await assert.rejects(late("select 1"));
});
test("budget reservation prevents overspend, automatic UTC reset, HTTP counters", async () => {
  await query("insert into keel_research_daily(day,estimated_bytes) values ($1,$2)", [
    new Date(at).toISOString().slice(0, 10),
    DAILY_BYTES - 1,
  ]);
  let called = 0;
  assert.equal(await guard(async () => called++), "budget");
  assert.equal(called, 0);
  assert.equal((await status()).status, "Budget paused");
  const tomorrow = () => at + 86400000;
  assert.equal(
    await guard(
      async ({ metrics }) => {
        metrics.ok = 2;
        metrics.limited = 1;
      },
      { now: tomorrow },
    ),
    "ok",
  );
  const next = await researchStatus(query, true, tomorrow());
  assert.equal(next.http_200, 2);
  assert.equal(next.http_429, 1);
  assert.equal(next.status, "Enabled");
});
test("oversized writes trip the guard before being sent", async () => {
  assert.equal(
    await guard(async ({ query }) => query("select $1::text", ["x".repeat(1000001)])),
    "budget",
  );
  assert.equal((await status()).status, "Budget paused");
});

const observe = async () => ({
  verified: false,
  execution_class: "Provider unavailable",
  jupiter_error_code: "timeout",
  decimals: 6,
});
const tick = (frame, time, quote = q) =>
  guard((ctx) =>
    researchTick(frame, ctx, { now: () => time, api: mock(quote)(), observe, researchKey: "" }),
  );
test("real discovery handoff to all books, position check exits without primary positions", async () => {
  const frame = await cycle({}, at, async () => ({ rows: [c] }), mock());
  const original = structuredClone(frame.state);
  assert.equal(await tick({ ...frame, mode: "Discovery", at }, at), "ok");
  assert.equal((await status()).synthetic, 4);
  assert.ok((await status()).write_bytes > 0);
  assert.equal(await tick({ mode: "Position check", log: [] }, at + 120000, { ...q, price: 2.2 }), "ok");
  const rows = await query("select status from keel_research_episodes");
  assert.equal(rows.length, 4);
  assert.ok(rows.every((x) => x.status === "Closed"));
  assert.equal((await status()).synthetic, 8);
  assert.deepEqual(frame.state, original);
});
test("6D.1 live delayed horizons use a matching pool and preserve missing observations", async () => {
  const frame = await cycle(
    {},
    at,
    async () => ({ rows: [{ ...c, attempt: 4 }] }),
    mock({ ...q, liq: 100 }),
  );
  assert.equal(await tick({ ...frame, mode: "Discovery", at }, at), "ok");
  const delayed = await query("select * from keel_research_delayed");
  assert.equal(delayed.length, 4);
  assert.ok(delayed.every(r => r.policy_version === "keel-research-6.1"));
  await settleDelayed(query, mock({ ...q, price: 2 })(), () => at + 900000);
  await settleDelayed(query, mock({ ...q, price: 100, pair: "other" })(), () => at + 3600000);
  await settleDelayed(query, mock()(), () => at + 3800000);
  const [row] = await query("select outcomes from keel_research_delayed");
  assert.equal(row.outcomes[15].return, 1);
  assert.equal(row.outcomes[60].status, "missing_quote");
  assert.equal(row.outcomes[60].return, null);
});

async function closed(
  mint,
  lock,
  pnl,
  synthetic = false,
  regime = "Strong",
  degraded = false,
  reason = "Target",
  book = "A",
) {
  const evidence = JSON.stringify({ verified: !synthetic });
  await query(
    `insert into keel_research_episodes(mint,lock_id,locked_at,source,portfolio,status,reason,
 checked_at,entry_at,exit_at,entry_price,exit_price,pnl,entry_evidence,exit_evidence,
 is_synthetic_quote,quote_source,execution_class,jupiter_http_status,ai_status,regime,data_degraded)
 values($1,$2,now(),'tracked',$3,'Closed',$4,now(),now(),now(),1,2,$5,$6,$6,$7,$8,$9,$10,'available',$11,$12)`,
    [
      mint,
      lock,
      book,
      reason,
      pnl,
      evidence,
      synthetic,
      synthetic ? "synthetic_fallback" : "jupiter",
      synthetic ? "Provider unavailable" : "Verified quote",
      synthetic ? 429 : 200,
      regime,
      degraded,
    ],
  );
}
test("50 distinct verified mints per portfolio, censor repeated and synthetic mints from the gate", async () => {
  for (let i = 0; i < 49; i++) await closed("a" + i, i, 1);
  await closed("a0", 60, 10);
  await closed("synthetic", 61, 10000, true);
  await closed("other", 62, 4, false, "Weak", false, "Target", "I");
  const report = await evaluateResearch(query);
  assert.equal(report.A.n, 49);
  assert.equal(report.A.preliminary, true);
  assert.equal(report.A.verified.overall.trades, 50);
  assert.equal(report.I.n, 1);
  assert.equal(report.A.synthetic.overall.expectancy_usd, 10000);
  await closed("fifty", 63, 1);
  const final = await evaluateResearch(query);
  assert.equal(final.A.preliminary, false);
  assert.equal(final.A.verified.excludingLargestWinner.expectancy_usd, 1);
});
test("distribution, single top winner removed, regime and degradation stay independent", async () => {
  await closed("a", 1, -5, false, "Normal", true, "Stop loss");
  await closed("b", 2, 5, false, "Normal");
  await closed("c", 3, 30);
  const { A } = await evaluateResearch(query);
  assert.equal(A.verified.overall.win_rate, 2 / 3);
  assert.equal(A.verified.overall.median_return_pct, 20);
  assert.equal(A.verified.overall.mean_return_pct, 40);
  assert.equal(A.verified.overall.expectancy_usd, 10);
  assert.equal(A.verified.excludingLargestWinner.expectancy_usd, 0);
  assert.equal(A.regimes.Normal.verified.overall.degraded, 1);
  assert.equal(A.regimes.Normal.verified.overall.n, 2);
  assert.equal(A.regimes.Weak.verified.overall.expectancy_usd, null);
});
test("five diagnostic categories and no fictitious winner in losing cohort", async () => {
  await closed("a", 1, -2, false, "Weak", false, "Stop loss");
  await closed("b", 2, -5, false, "Weak", false, "Time limit");
  await closed("c", 3, -10, true);
  await db.exec(`insert into keel_research_episodes(mint,lock_id,locked_at,source,portfolio,status,reason,
 checked_at,rejection_at,ai_status,ai_verdict) values
 ('d',4,now(),'tracked','A','Rejected','Thin liquidity',now(),now(),'not_requested',null),
 ('e',5,now(),'tracked','A','Rejected','AI veto',now(),now(),'available','VETO')`);
  const { A } = await evaluateResearch(query);
  for (const field of ["intake_signal", "mechanical_filter", "ai_veto", "execution", "exit_timing"])
    assert.equal(A.diagnostics[field], 1, field);
  assert.equal(A.verified.excludingLargestWinner.trades, 2);
});

test("five minute due discovery can wake after the four-minute position tick, never inside a lease", async () => {
  const simulate = async () => ({
    state: { mode: "Discovery", issues: [], discovery: Date.now() },
    log: [],
  });
  await query("update keel_agent set state=$1,last_start=now()-interval '60 seconds'", [
    JSON.stringify({ discovery: Date.now() - 240000 }),
  ]);
  assert.equal((await run(query, simulate)).skipped, true);
  await query("update keel_agent set state=$1,lease_until=now()+interval '10 seconds'", [
    JSON.stringify({ discovery: Date.now() - 301000 }),
  ]);
  assert.equal((await run(query, simulate)).skipped, true);
  await db.exec("update keel_agent set lease_until=null");
  assert.ok((await run(query, simulate)).id);
});
test("C alone may use an explicitly shared Groq key on a score rejection", async (t) => {
  const old = process.env.GROQ_API_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = old;
  });
  process.env.GROQ_API_KEY = "research";
  const frame = await cycle(
    {},
    at,
    async () => ({ rows: [{ ...c, wallets: 0 }] }),
    mock({ ...q, liq: 15100, buys: 13 }),
  );
  assert.equal(frame.log[0].reason, "Score 80 below entry");
  let calls = 0;
  const api = {
    ...mock()(),
    think: async (q, opts) => {
      calls++;
      assert.equal(opts.researchKey, "research");
      return { action: "SUPPORT" };
    },
  };
  const result = await guard((ctx) =>
    researchTick({ ...frame, mode: "Discovery", at }, ctx, {
      api,
      observe,
      now: () => at,
      researchKey: "research",
    }),
  );
  assert.equal(result, "ok");
  assert.equal(calls, 1);
  assert.deepEqual(await query("select portfolio from keel_research_episodes where status='Open'"), [
    { portfolio: "C" },
  ]);
  assert.equal(frame.state.used, 0);
});
test("count actual Jupiter legs and 429s once across shared portfolio quotes", async (t) => {
  const frame = await cycle({}, at, async () => ({ rows: [c] }), mock());
  await query("insert into tokens values ($1,6)", [mint]);
  let legs = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("dexscreener"))
      return Response.json([
        {
          chainId: "solana",
          baseToken: { address: "So11111111111111111111111111111111111111112" },
          quoteToken: { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
          priceUsd: "100",
          liquidity: { usd: 10000 },
        },
      ]);
    legs++;
    const p = Object.fromEntries(new URL(url).searchParams);
    return legs === 1
      ? Response.json({
          ...p,
          inAmount: p.amount,
          outAmount: "25000000",
          otherAmountThreshold: "24900000",
          routePlan: [{ swapInfo: { ammKey: "p" } }],
          priceImpactPct: "0.001",
        })
      : new Response(null, { status: 429, headers: { "Retry-After": "30" } });
  });
  assert.equal(
    await guard((ctx) =>
      researchTick({ ...frame, at, mode: "Discovery" }, ctx, { now: () => at, api: mock()() }),
    ),
    "ok",
  );
  const state = await status();
  assert.equal(legs, 2);
  assert.equal(state.http_200, 1);
  assert.equal(state.http_429, 1);
  assert.equal(state.synthetic, 4);
});
test("one tied winner removed, empty books return null metrics and zero diagnostics", async () => {
  await closed("a", 1, 10);
  await closed("b", 2, 10);
  await closed("c", 3, -5);
  const { A, C } = await evaluateResearch(query);
  assert.equal(A.verified.excludingLargestWinner.expectancy_usd, 2.5);
  assert.equal(C.diagnostics.execution, 0);
  assert.equal(C.verified.overall.win_rate, null);
});
