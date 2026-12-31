import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { cycle, seal, aiFailOpen, failOpenReason } from "../src/lib/engine.mjs";
import { gate, researchGate, mark, primaryMark, initial, marketChecks, scoreCard, scenarioPnl, counterfactuals, policy, primaryObserve } from "../src/lib/rules.mjs";
import { observation } from "../src/lib/research/memory.mjs";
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
  mint,pair:"fixture-pool",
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
const batch = async () => ({rows: [{mint, lockId: "123", firstSeen: now, origin: "Keel lock", attempt: 1, wallets: 0}]});
const mock = () => ({

  quotes: async () => ({ [mint]: q }),
  safety: async () => risk,
  think: async () => ({
    action: "SUPPORT",
    reason: "Strong 5m buy flow and $25K liquidity",
    risk: "Exit if liquidity drops below $12K",
    model: "fixture",
  }),
});
test("Primary liquidity starts at $8.5K while Research keeps $12K", () => {
  assert.equal(gate({ ...q, liq: 8499 }), "Thin liquidity");
  assert.equal(gate({ ...q, liq: 8500 }), "Safety pending");
  assert.equal(researchGate({ ...q, liq: 11999 }), "Thin liquidity");
  assert.equal(researchGate({ ...q, liq: 12000 }), "Safety pending");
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
  const { state, log } = await cycle({}, now, batch, mock);
  assert.equal(seal(log[0].snapshot), state.open[0].digest);
  const next = await cycle(state, now + 610000, batch, mock);
  assert.equal(next.state.open.length, 1);
  // Observe-first: a -30% move no longer stops Primary out.
  const dip = await cycle(state, now + 120000, batch, () => ({
    ...mock(),
    quotes: async () => ({ [mint]: { ...q, price: 0.7 } }),
  }));
  assert.equal(dip.state.closed.length, 0);
  assert.equal(dip.state.open.length, 1);
  assert.equal(dip.state.used, state.used);
  // Research mark() keeps the original stop.
  assert.equal(mark(state.open[0], { ...q, price: 0.7 }, now + 120000).exit, "Stop loss");
  const a = state.open[0];
  assert.equal(mark(a, null, now).stale, true);
  assert.equal(mark({ ...a, peak: 1.6 }, q, now).exit, "Trailing stop");
  assert.equal(mark(a, { ...q, price: 2, mc: 22000 }, now).hit2x, now);
  assert.equal(mark(a, q, now + 21600000).exit, "Time limit");
});
test("cap, outage and veto prevent entry and failed model does not burn cap", async () => {
  const failed = await cycle({}, now, batch, () => ({
    ...mock(),
    think: async () => null,
  }));
  assert.equal(failed.state.open.length, 0);
  assert.equal(failed.state.used, 0);

  const vetoed = await cycle({}, now, batch, () => ({
    ...mock(),
    think: async () => ({
      action: "VETO",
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
  assert.equal((await cycle(s, now, batch, mock)).state.open.length, 0);
});
test("AI fallback uses free models first, then KEEL_AI_API_KEY, rejects bad JSON/placeholders, logs usage", async (t) => {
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
                  action: "VETO",
                  reason: "Strong liquidity and balanced flow",
                  risk: "invalidation",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        });
      }
      if (calls === 3) return new Response("", {status:503});
      return Response.json({
        choices: [
          {
            message: {
              content:
                "```json\n" +
                JSON.stringify({
                  action: "VETO",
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
    const starts=[];
    const result = await providers(
      (e) => errors.push(e),
      (entry) => logged.push(entry),
      async(sql,args)=>{if(sql.includes("INSERT INTO provider_daily_admissions")){starts.push(args[0]);return [{admitted:1}];}return [];}
    ).think({ ...q, score: 90, rug: 5 });
    assert.equal(result.action, "VETO");
    assert.deepEqual(authHeaders,["Bearer fixture-groq","Bearer fixture-or","Bearer fixture-or","Bearer fixture-keel"]);
    assert.deepEqual(errors,["Groq","OpenRouter","OpenRouter GLM"]);
    assert.equal(starts.length,4);
    assert.equal(logged.length,4);
    assert.equal(logged[0].ok,false);
    assert.equal(logged[1].ok,false);
    assert.equal(logged[2].ok,false);
    assert.equal(logged[3].ok,true);
    assert.equal(logged[3].feature,"agent_review");
    assert.throws(() =>
      parseReviewResponse(
        JSON.stringify({
          action: "SUPPORT",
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
  const first = await cycle({}, now, async () => { throw Error("HTTP 503"); }, mock);
  assert.ok(first.state.issues.some((x) => x.includes("Lock intake")));
  const posCheck = await cycle(first.state, now + 120000, batch, mock);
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
    await setup(db);
    const simulate = (s, n) => cycle(s, n, batch, mock);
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
import { intakeSql, dueSql } from "../src/lib/intake.mjs";
const migration = readFileSync("db/migrations/0074_agent_intake.sql", "utf8");
async function setup(db) {
  await db.exec(`
    create schema pipzo;
    create table pipzo.selected_wallets(address text,enabled boolean,added_at timestamptz);
    insert into pipzo.selected_wallets values ('a',true,now()),('b',true,now());
    create table conf80_locks(mint text primary key, locked_at timestamptz, symbol text);
    create table wallets(address text, enabled boolean, role text, created_at timestamptz);
    create table raw_events(mint text, wallet text, err boolean, side text, ingested_at timestamptz, block_time timestamptz);
    insert into wallets values ('a',true,null,'epoch'),('b',true,null,'epoch'),('c',true,'sniper_source','epoch');
  `);
  await db.exec(migration);
  await db.exec(migration);
}
const sql73 = readFileSync("db/migrations/0073_agent.sql","utf8");
test("Phase 0 replay: 16 locks, tied timestamps, provenance, atomic retry and late commits", async () => {
  const db = new PGlite();
  const query = async (s, args) => (await db.query(s,args)).rows;
  try {
    await db.exec(sql73);
    await setup(db);
    const id = "11111111-1111-1111-1111-111111111111";
    await db.exec(`update keel_agent set owner='${id}',lease_until=now()+interval '80 seconds';
      update keel_intake_cursor set start_at='2026-12-26 04:32Z', watermark='2026-12-26 04:32Z', reconcile_at='2026-12-26 04:32Z'`);
    const fixtures = JSON.parse(readFileSync("test/fixtures/locks.json"));
    // Translate only the clock so the test also works before the fixture date.
    await db.exec("set timezone='UTC'");
    const shift = (await query("select floor(extract(epoch from now()))::bigint - 1798275900 as delta"))[0].delta;
    await query("update keel_intake_cursor set start_at=start_at+$1::bigint*interval '1 second',watermark=watermark+$1::bigint*interval '1 second',reconcile_at=reconcile_at+$1::bigint*interval '1 second'",[shift]);
    for (const [m,sym,us] of fixtures) {
      await query("insert into conf80_locks values ($1,'epoch'::timestamptz + $2::bigint*interval '1 microsecond' + $3::bigint*interval '1 second',$4)",[m,us,shift,sym]);
      await query("insert into raw_events values ($1,$2,false,'buy','epoch','epoch')",[m,sym==="Freenet"?"c":"a"]);
    }
    await db.exec("begin");
    assert.equal((await query(intakeSql,[id]))[0].added,16);
    await db.exec("rollback");
    assert.equal((await query("select * from keel_candidates")).length,0);
    assert.deepEqual((await query(intakeSql,[id]))[0],{added:16,review:1});
    assert.equal((await query(intakeSql,[id]))[0].added,0);
    const stored = await query("select mint,lock_id::text as id from keel_candidates");
    for (const [m,,us] of fixtures)
      assert.equal(stored.find(x=>x.mint===m).id,(BigInt(us)+BigInt(shift)*1000000n).toString());
    await db.exec(`insert into conf80_locks select 'near',watermark-interval '4 minutes','near' from keel_intake_cursor;
      insert into conf80_locks select 'older',watermark-interval '25 minutes','older' from keel_intake_cursor`);
    assert.equal((await query(intakeSql,[id]))[0].added,1);
    assert.equal((await query("select mint from keel_candidates where mint='near'")).length,1);
    assert.equal((await query(intakeSql,[id]))[0].added,1);
    await query("update conf80_locks set locked_at=now() where mint=$1",[fixtures[0][0]]);
    assert.equal((await query(intakeSql,[id]))[0].added,1);
    assert.equal((await query("select * from keel_candidates")).length,19);
    assert.ok(!(await query(dueSql)).some(x=>x.symbol==='Freenet'));
  } finally {await db.close()}
});

test("durable lock loop remembers blockers, ignores legacy retries, refreshes votes and journals exactly once",async()=>{
  let db=new PGlite();
  const query=async(s,a)=>(await db.query(s,a)).rows;
  try {
    await db.exec(sql73);
    await setup(db);
    await query("insert into conf80_locks values ($1,now()-interval '1 minute','TEST')",[mint]);
    await query("insert into raw_events select $1,address,false,'buy',now()-interval '2 minutes',now()-interval '2 minutes' from wallets",[mint]);
    await db.exec(`update keel_agent set state='{"open":[],"closed":[],"net":0,"count":0,"waiting":[{"mint":"old","attempt":1}]}';`);
    const first = (s,n,load)=>cycle(s,n,load,()=>({...mock(),quotes:async(ids)=>{
      if(ids.length) assert.deepEqual(ids,[mint]);
      return {[mint]:{...q,liq:8000}};
    }}));
    await run(query,first);
    const read=async()=> (await query("select state from keel_agent"))[0].state;
    const loadDataDir = await db.dumpDataDir();
    await db.close();
    db = new PGlite({loadDataDir});
    const stored=await read();
    assert.equal(stored.scan[0].facts.wallets,2);
    assert.equal(stored.scan[0].reason,"Thin liquidity");
    assert.equal(stored.scan[0].retry,true);
    await db.exec(`update keel_agent set last_start=null,state=state-'discovery';
      update keel_candidates set next_check=now();
      update raw_events set block_time=now()-interval '20 minutes'`);
    await run(query,(s,n,load)=>cycle(s,n,load,mock));
    const next=await read();
    assert.equal(next.scan[0].facts.previousReason,"Thin liquidity");
    assert.equal(next.scan[0].facts.previousLiquidity,8000);
    assert.equal(next.scan[0].facts.attempt,2);
    assert.equal(next.scan[0].facts.wallets,0);
    assert.equal(next.open[0].liq,25000);
    assert.equal((await query("select status from keel_candidates"))[0].status,"Open");
    assert.equal((await query(dueSql)).length,0);
    assert.equal((await loadHistory(query)).total,2);
    await db.exec(`
      insert into conf80_locks select 'token'||i,now()-interval '1 minute','TEST' from generate_series(1,30) i;
      insert into keel_candidates(mint,lock_id,locked_at,source,status,next_check,attempts)
        select mint,1,locked_at,'tracked','Queued',locked_at,
          case when substring(mint,6)::int <= 10 then 1 else 0 end
        from conf80_locks where mint like 'token%';
    `);
    const due=await query(dueSql);
    assert.equal(due.length,18);
    assert.equal(due.filter(x=>x.attempts>0).length,6);
    assert.equal((await query("select mint from keel_candidates where next_check is not null")).length,30);
  } finally {await db.close()}
});

test("provider failures, field gaps and fourth check",async(t)=>{
  for(const [error,code] of [["HTTP 429","RATE_LIMIT"],["HTTP 503","HTTP_503"]]){
    const {log}=await cycle({},now,batch,()=>({...mock(),quotes:async()=>{throw Error(error)}}));
    assert.equal(log[0].facts.quoteCode,code);
    assert.ok(log[0].retry);
  }
  const fourth=async()=>({rows:[{...(await batch()).rows[0],attempt:4}]});
  const {log}=await cycle({},now,fourth,()=>({...mock(),quotes:async()=>({[mint]:{...q,change:null}})}));
  assert.equal(log[0].facts.quoteCode,"MISSING_CHANGE");
  assert.equal(log[0].retry,false);
  t.mock.method(globalThis,"fetch",async()=>Response.json([{chainId:"solana",dexId:"raydium",baseToken:{address:mint},priceUsd:1}]));
  const diag={};
  await providers(()=>{}).quotes([mint],diag);
  assert.equal(diag[mint],"MISSING_CAP");
});
test("WAIT never opens and schedules a retry",async()=>{
 const {state,log}=await cycle({},now,batch,()=>({...mock(),think:async()=>({...await mock().think(),action:"WAIT"})}))
 assert.equal(state.open.length,0)
 assert.equal(log[0].kind,"Wait")
 assert.equal(log[0].retry,true)
})

import {scanStateSql,scanState} from "../src/lib/scan-state.mjs";
test("lock-time votes include non-selected tracked sources, exclude disabled, special, late and stale buyers; scan reads current queue",async()=>{
 const db=new PGlite();
 const query=async(s,a)=>(await db.query(s,a)).rows;
 try{
 await db.exec(sql73);await setup(db);
 await db.exec(`
 insert into wallets values ('unlisted',true,null,'epoch'),('off',false,null,'epoch'),('late',true,null,'epoch'),('old',true,null,'epoch');
 update pipzo.selected_wallets set enabled=false where address='a';
 insert into conf80_locks values ('unpaid',now()-interval '30 minutes','unpaid');
 insert into raw_events select 'unpaid',address,false,'buy',
 now()-case when address='late' then interval '29 minutes' else interval '31 minutes' end,
 now()-case when address='old' then interval '41 minutes' else interval '34 minutes' end from wallets where address<>'b';
 insert into raw_events select * from raw_events where wallet='unlisted';
 insert into keel_candidates(mint,lock_id,locked_at,source,status,next_check,attempts)
 select mint,123,locked_at,'tracked','Wait',now(),2 from conf80_locks;
 insert into keel_candidates(mint,lock_id,locked_at,source,status) values
 ('FREENET',456,now(),'tracked','Expired'),('FREENET',457,now(),'sniper_source','Review'),('other',458,now(),'sniper_source','Review');
 update keel_agent set state='{"intake":{"added":0,"review":0},"scan":[{"mint":"FREENET","kind":"Wait","retry":true,"facts":{"lockId":"456"}}]}';
 `);
 assert.equal((await query(dueSql))[0].wallets,1);
 await db.exec("insert into raw_events values ('unpaid','b',false,'buy',now()-interval '32 minutes',now()-interval '33 minutes')");
 assert.equal((await query(dueSql))[0].wallets,2);
 const [row]=await query(scanStateSql);
 const view=scanState(row);
 assert.equal(view.intake.review,2);
 assert.equal(view.scan[0].kind,"Expired");
 assert.equal(row.state.scan[0].kind,"Wait");
 } finally{await db.close()}
});
test("0075 applies twice locally without changing existing token rows",async()=>{
 const db=new PGlite()
 try{
 const ddl=readFileSync("db/migrations/0075_primary_lp_lock.sql","utf8")
 await db.exec("create table tokens(mint text);insert into tokens values ('m');"+ddl+ddl);
 assert.deepEqual((await db.query("select * from tokens")).rows,[{mint:"m",primary_lp_lock_pct:null,primary_pool_address:null,primary_lp_observed_at:null}])
 }finally{await db.close()}
})

test("review failures are classified without leaking raw messages and cannot inject position fields",async()=>{
 for(const [error,code] of [[new SyntaxError("secret"),"INVALID_RESPONSE"],[new DOMException("secret","TimeoutError"),"TIMEOUT"],[Error("Invalid review action"),"INVALID_ACTION"]]){
 const {state}=await cycle({},now,batch,()=>({...mock(),think:async()=>{throw error}}))
 assert.equal(state.open.length,0)
 assert.ok(state.issues.includes("Model · "+code))
 }
 const {state}=await cycle({},now,batch,()=>({...mock(),think:async()=>({...await mock().think(),mint:"wrong",price:9000})}))
 assert.equal(state.open[0].mint,mint)
 assert.equal(state.open[0].price,q.price)
})

test("AI failure diagnostics persist shared cooldown and redact provider bodies",async t=>{
 const old={...process.env};
 try{
 Object.assign(process.env,{VERCEL_OIDC_TOKEN:"fake-key",GROQ_API_KEY:"fake-key",OPENROUTER_API_KEY:"fake-key"})
 let requests=0
 t.mock.method(globalThis,"fetch",async(url,opts)=>{
 requests++
 if(url.includes("openrouter"))return new Response("sensitive",{status:429,headers:{"Retry-After":"1200"}})
 assert.equal(JSON.parse(opts.body).response_format.type,"json_schema")
 return Response.json({choices:[{finish_reason:url.includes("groq")?"stop":"length",message:{content:"sensitive"}}]})
 })
 const starts=[];const backoffs=[];
 const query=async(sql,args)=>{if(sql.includes("INSERT INTO provider_daily_admissions")){starts.push(args[0]);return [{admitted:1}];}if(sql.includes("UPDATE provider_slots"))backoffs.push(args);return [];};
 const make=(warn)=>({...mock(),think:providers(warn,null,query).think})
 const {state,log}=await cycle({},now,batch,make)
 assert.equal(state.open.length,0)
 assert.equal(state.used,0)
 assert.deepEqual(log[0].facts.routesLog.map(x=>[x.status,x.code]),[[200,"INVALID_RESPONSE"],[429,"RATE_LIMIT"],[null,"COOLDOWN"],[200,"TRUNCATED_REVIEW"]])
 assert.doesNotMatch(JSON.stringify(state),/sensitive|fake-key/)
 await cycle(state,now+610000,batch,make)
 assert.equal(requests,5)
 assert.equal(starts.length,5)
 assert.equal(backoffs.length,5)
 }finally{for(const k of ["VERCEL_OIDC_TOKEN","GROQ_API_KEY","OPENROUTER_API_KEY"])if(old[k]==null)delete process.env[k];else process.env[k]=old[k]}
})

test("Wait tiers follow the current quote, with a strict lock-time deadline", async () => {
  async function check(attempt, market, age = 0) {
    const intake = async () => ({ rows: [{ ...(await batch()).rows[0], attempt }] });
    const { log, state } = await cycle({}, now + age, intake, () => ({
      ...mock(), quotes: async () => ({ [mint]: { ...q, buys: 1, ...market } }),
    }));
    assert.equal(log[0].kind, "Wait");
    assert.equal(state.scan[0].kind, log[0].retry ? "Wait" : "Expired");
    return log[0];
  }
  for (const [market, limit] of [
    [{ liq: 4999 }, 2], [{ mc: 10999 }, 2], [{ liq: 5000 }, 4],
    [{ liq: 9999 }, 4], [{ change: null }, 4], [{ liq: 10000 }, 8],
  ]) {
    for (let attempt = 1; attempt <= limit; attempt++) {
      const e = await check(attempt, market);
      assert.equal(e.maxAttempts, limit);
      assert.equal(e.retry, attempt < limit);
      assert.equal(e.nextCheck, attempt === limit ? undefined : now + (attempt < 4 ? 300000 : 600000));
    }
  }
  for (const market of [{ liq: 9999 }, { mc: 9000 }, { change: null }])
    assert.equal((await check(5, market)).retry, false);
  assert.equal((await check(7, { liq: 10000 }, 4800000)).retry, false);
  assert.equal((await check(7, { liq: 10000 }, 4799999)).retry, true);
});

test("durable retries reach eight through the linked journal under the original 0074 constraint", async () => {
  const db = new PGlite();
  const query = async (s,a) => (await db.query(s,a)).rows;
  try {
    await db.exec(sql73);
    await setup(db);
    await query("insert into conf80_locks values ($1,now()-interval '1 minute','TEST')",[mint]);
    await query("insert into raw_events values ($1,'a',false,'buy',now()-interval '2 minutes',now()-interval '2 minutes')", [mint]);
    for (let i = 1; i <= 8; i++) {
      await db.exec("update keel_agent set last_start=null,state=state-'discovery'; update keel_candidates set next_check=now() where next_check is not null");
      await run(query,(s,n,load)=>cycle(s,n,load,()=>({
        ...mock(), quotes: async () => ({ [mint]: { ...q, buys: 1, liq: 10000 } }),
      })));
      const [row] = await query("select k.*,j.decisions from keel_candidates k join keel_cycles j on j.id=k.last_cycle");
      const [event] = row.decisions;
      assert.equal(event.facts.attempt,i);
      assert.equal(row.attempts,Math.min(i,4));
      assert.equal(row.status,i === 8 ? "Expired" : "Wait");
      if (i === 8) assert.equal(row.next_check,null);
      else assert.equal(+row.next_check,event.at + (i < 4 ? 300000 : 600000));
    }
    assert.deepEqual(await query(dueSql),[]);
  } finally { await db.close(); }
});

// --- Quant review: pool age floor, AI fail-open, counterfactual P&L ---
const ageCheck = (age) => marketChecks({ ...q, age }).find((c) => c.label === "Pool age");

test("pool age gate is a minimum-only 10m floor with no 24h ceiling", async () => {
  assert.equal(ageCheck(9.99).pass, false);
  assert.equal(ageCheck(9.99).reason, "Pool under 10m");
  for (const age of [10, 60, 1440, 1441, 10080]) {
    assert.equal(ageCheck(age).pass, true, "age " + age);
    assert.equal(gate({ ...q, age }, risk), 100, "gate age " + age);
  }
  assert.equal(ageCheck(10080).target, "≥ 10 min");
  assert.equal(gate({ ...q, age: 5 }, risk), "Pool under 10m");

  const withAge = (age, extra = {}) => () => ({
    ...mock(),
    quotes: async () => ({ [mint]: { ...q, age, ...extra } }),
  });
  const young = await cycle({}, now, batch, withAge(5));
  assert.equal(young.log[0].kind, "Wait");
  assert.equal(young.log[0].reason, "Pool under 10m");
  assert.equal(young.log[0].retry, true);

  for (const age of [10, 1440, 1441, 10080]) {
    const r = await cycle({}, now, batch, withAge(age));
    assert.equal(r.log[0].kind, "Open", "age " + age);
    assert.equal(r.state.open.length, 1);
  }
  // A multi-day pool failing another market check waits instead of being skipped forever.
  const oldThin = await cycle({}, now, batch, withAge(10080, { liq: 5000 }));
  assert.equal(oldThin.log[0].kind, "Wait");
  assert.equal(oldThin.log[0].reason, "Thin liquidity");
});

test("research memory keeps observing multi-day pools and still waits under 10m", () => {
  const at = now;
  const row = { mint, id: String(BigInt(at - 600000) * 1000n), symbol: "TEST", price: 1, liq: 25000 };
  const quote = (age) => ({ ...q, age, mint, pair: "pair", used_cache: false });
  assert.equal(observation(row, quote(10080), at).next_due != null, true);
  assert.equal(observation(row, quote(5), at).next_due != null, true);
  assert.equal(observation(row, quote(10080), at).snapshot.blocker, "Market checks passed");
});

test("KEEL_AI_FAIL_OPEN flag parsing", () => {
  for (const v of [undefined, "", "0", "false", "yes", "TRUE"]) assert.equal(aiFailOpen({ KEEL_AI_FAIL_OPEN: v }), false, String(v));
  assert.equal(aiFailOpen({}), false);
  assert.equal(aiFailOpen({ KEEL_AI_FAIL_OPEN: "1" }), true);
  assert.equal(aiFailOpen({ KEEL_AI_FAIL_OPEN: "true" }), true);
});

test("AI fail-open opens only when the model is unavailable and the flag is on", async () => {
  const old = process.env.KEEL_AI_FAIL_OPEN;
  const unavailable = [
    async () => null,
    async () => { throw new DOMException("secret", "TimeoutError"); },
    async () => ({ action: "BUY" }),
  ];
  const verdict = (action) => async () => ({ action, reason: "Fixture verdict reason text", risk: "Fixture invalidation trigger", model: "fixture" });
  try {
    for (const flag of [undefined, "0"]) {
      if (flag == null) delete process.env.KEEL_AI_FAIL_OPEN; else process.env.KEEL_AI_FAIL_OPEN = flag;
      for (const think of unavailable) {
        const r = await cycle({}, now, batch, () => ({ ...mock(), think }));
        assert.equal(r.state.open.length, 0);
        assert.equal(r.log[0].kind, "Wait");
        assert.equal(r.log[0].reason, "Model unavailable");
        assert.equal(r.log[0].facts.aiStatus, "unavailable");
      }
    }
    for (const flag of ["1", "true"]) {
      process.env.KEEL_AI_FAIL_OPEN = flag;
      for (const think of unavailable) {
        const r = await cycle({}, now, batch, () => ({ ...mock(), think }));
        assert.equal(r.state.open.length, 1, flag);
        const pos = r.state.open[0];
        assert.equal(pos.aiStatus, "unavailable");
        assert.equal(pos.reason, failOpenReason);
        assert.equal(pos.action, "FAIL_OPEN");
        assert.equal(pos.mint, mint);
        assert.equal(pos.price, q.price);
        assert.equal(r.log[0].kind, "Open");
        assert.equal(r.log[0].reason, failOpenReason);
        assert.equal(r.log[0].aiStatus, "unavailable");
        assert.equal(JSON.parse(r.log[0].snapshot).aiStatus, "unavailable");
        assert.equal(r.log[0].digest, seal(r.log[0].snapshot));
        assert.equal(r.state.used, 0, "unavailable model does not burn the daily cap");
      }
      // Explicit WAIT / VETO are still respected.
      const waited = await cycle({}, now, batch, () => ({ ...mock(), think: verdict("WAIT") }));
      assert.equal(waited.state.open.length, 0);
      assert.equal(waited.log[0].kind, "Wait");
      const vetoed = await cycle({}, now, batch, () => ({ ...mock(), think: verdict("VETO") }));
      assert.equal(vetoed.state.open.length, 0);
      assert.equal(vetoed.log[0].kind, "Veto");
      const supported = await cycle({}, now, batch, () => ({ ...mock(), think: verdict("SUPPORT") }));
      assert.equal(supported.state.open.length, 1);
      assert.equal(supported.state.open[0].action, "SUPPORT");
      assert.notEqual(supported.state.open[0].aiStatus, "unavailable");

      // Gates before the model still block: score floor, safety, market, capacity.
      const weak = await cycle({}, now, batch, () => ({ ...mock(), think: async () => null,
        quotes: async () => ({ [mint]: { ...q, liq: 14000, volume: 6000 } }) }));
      assert.equal(weak.state.open.length, 0);
      assert.match(weak.log[0].reason, /^Score \d+ below entry$/);
      const rugged = await cycle({}, now, batch, () => ({ ...mock(), think: async () => null, safety: async () => ({ ...risk, rugged: true }) }));
      assert.equal(rugged.state.open.length, 0);
      const young = await cycle({}, now, batch, () => ({ ...mock(), think: async () => null, quotes: async () => ({ [mint]: { ...q, age: 5 } }) }));
      assert.equal(young.state.open.length, 0);
      // Observe-first: Primary open positions are uncapped, so three open no longer block a fourth.
      const full = { ...initial(), open: [1, 2, 3].map((i) => ({ mint: "M" + i, symbol: "M" + i, price: 1, mc: 11000, peak: 1, at: now, checked: now, last: 1, pnl: 0 })) };
      const uncapped = await cycle(full, now, batch, () => ({ ...mock(), think: async () => null, quotes: async (mints) => Object.fromEntries(mints.map((m) => [m, { ...q, mint: m }])) }));
      assert.equal(uncapped.state.open.some((x) => x.mint === mint), true);
      assert.equal(uncapped.state.open.length, 4);
    }
  } finally {
    if (old == null) delete process.env.KEEL_AI_FAIL_OPEN; else process.env.KEEL_AI_FAIL_OPEN = old;
  }
});

test("counterfactual P&L uses Primary size and fees", () => {
  assert.equal(policy.size, 25);
  assert.equal(policy.fee, 0.01);
  assert.equal(scenarioPnl(2).toFixed(2), "24.01");
  assert.equal(scenarioPnl(policy.stop).toFixed(2), "-5.40");
  assert.equal(scenarioPnl(1).toFixed(2), (-25 * (1 - 0.99 / 1.01)).toFixed(2));
  for (const bad of [null, undefined, NaN, 0, -1, "abc"]) assert.equal(scenarioPnl(bad), null);
  const c = counterfactuals({ peak: 1.5 });
  assert.equal(c.target.toFixed(2), "24.01");
  assert.equal(c.peak.toFixed(2), scenarioPnl(1.5).toFixed(2));
  assert.equal(c.stop.toFixed(2), "-5.40");
  assert.equal(counterfactuals({}).peak, null);
  assert.equal(counterfactuals({ peak: null }).peak, null);
  assert.equal(counterfactuals(undefined).peak, null);
  // Matches the live mark() P&L for the same ratio.
  const a = { price: 1, mc: 11000, peak: 1, at: now };
  assert.equal(mark(a, { ...q, price: 1.5 }, now).pnl, scenarioPnl(1.5));
});

// --- Observe-first Primary exits ---
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const mkMint = (i) => B58[i % 58] + B58[Math.floor(i / 58) % 58] + "m".repeat(42);
const held = (m, extra = {}) => ({ ...q, mint: m, symbol: m.slice(0, 2), price: 1, at: now, checked: now, last: 1, peak: 1, pnl: 0, digest: "d-" + m, ...extra });
const quoteAll = (over = {}) => async (mints) => Object.fromEntries(mints.map((m) => [m, { ...q, mint: m, ...(over[m] || {}) }]));

test("Primary opens more than 3 positions with no capacity block", async () => {
  assert.equal(primaryObserve.capacity, null);
  assert.equal(policy.capacity, 3, "Research keeps its 3-position book capacity");
  let state = { ...initial(), open: [1, 2, 3, 4].map((i) => held(mkMint(i))) };
  // One AI review per discovery scan, so the 5th opens on a later scan.
  for (let k = 0; k < 2 && state.open.length < 5; k++) {
    const r = await cycle(state, now + k * 310000, batch, () => ({ ...mock(), quotes: quoteAll() }));
    assert.ok(!r.log.some((x) => x.reason === "All positions filled"));
    state = r.state;
  }
  assert.equal(state.open.length, 5);
  assert.ok(state.open.some((x) => x.mint === mint));
});

test("Primary observe-first keeps -50%, 12h-old and 30%-off-peak positions open", async () => {
  const a = mkMint(11), b = mkMint(12), c = mkMint(13);
  const state = {
    ...initial(),
    open: [
      held(a),
      held(b, { at: now - 12 * 3600000 }),
      held(c, { peak: 1.6 }),
    ],
  };
  const r = await cycle(state, now + 60000, async () => ({ rows: [] }), () => ({
    ...mock(),
    quotes: quoteAll({ [a]: { price: 0.5 }, [b]: { price: 1.1 }, [c]: { price: 1.12 } }),
  }));
  assert.equal(r.state.open.length, 3);
  assert.equal(r.state.closed.length, 0);
  assert.ok(!r.log.some((x) => x.kind === "Exit"));
  // Same inputs still exit under Research mark().
  assert.equal(mark(state.open[0], { ...q, price: 0.5 }, now).exit, "Stop loss");
  assert.equal(mark(state.open[1], { ...q, price: 1.1 }, now).exit, "Time limit");
  assert.equal(mark(state.open[2], { ...q, price: 1.12 }, now).exit, "Trailing stop");
  assert.equal(primaryMark(state.open[2], { ...q, price: 1.12 }, now).exit, null);
});

test("Primary books 2x as Target and keeps tracking post-2x upside", async () => {
  const a = mkMint(21);
  const state = { ...initial(), open: [held(a)] };
  const hit = await cycle(state, now + 60000, async () => ({ rows: [] }), () => ({ ...mock(), quotes: quoteAll({ [a]: { price: 2.05, mc: 22550 } }) }));
  assert.equal(hit.state.open.length, 0);
  const closed = hit.state.closed[0];
  assert.equal(closed.exit, "Target");
  assert.equal(closed.pnl, scenarioPnl(2.05));
  assert.equal(hit.state.net, closed.pnl);
  assert.equal(hit.state.count, 1);
  assert.equal(hit.state.postTrack.length, 1);
  assert.equal(closed.postPeak, 2.05);

  let asked = [];
  const run = await cycle(hit.state, now + 180000, async () => ({ rows: [] }), () => ({
    ...mock(),
    quotes: async (mints) => { asked = mints; return quoteAll({ [a]: { price: 3.5, mc: 38500 } })(mints); },
  }));
  assert.ok(asked.includes(a), "booked winner is quoted again");
  const t = run.state.postTrack[0];
  assert.equal(t.postPeak, 3.5);
  assert.equal(t.postPeakAt, now + 180000);
  assert.equal(t.postLastRatio, 3.5);
  assert.equal(t.pnl, closed.pnl, "booked profit unchanged");
  assert.equal(t.checked, closed.checked, "exit time unchanged");
  assert.equal(run.state.closed[0].postPeak, 3.5);
  assert.equal(run.state.closed[0].peak, closed.peak, "pre-exit peak kept for counterfactuals");
  assert.equal(run.state.net, closed.pnl);
  assert.equal(run.state.count, 1);

  // Pullback lowers last but not the post-2x peak.
  const back = await cycle(run.state, now + 300000, async () => ({ rows: [] }), () => ({ ...mock(), quotes: quoteAll({ [a]: { price: 2.4 } }) }));
  assert.equal(back.state.postTrack[0].postPeak, 3.5);
  assert.equal(back.state.postTrack[0].postLastRatio, 2.4);

  // Missing quote leaves the last observation intact.
  const miss = await cycle(back.state, now + 420000, async () => ({ rows: [] }), () => ({ ...mock(), quotes: async () => ({}) }));
  assert.equal(miss.state.postTrack[0].postPeak, 3.5);
  assert.equal(miss.state.postTrack[0].postLastRatio, 2.4);

  // After 7 days the winner is no longer quoted.
  asked = [];
  const old = await cycle(back.state, closed.checked + 7 * 86400000, async () => ({ rows: [] }), () => ({
    ...mock(),
    quotes: async (mints) => { asked = mints; return quoteAll({ [a]: { price: 9 } })(mints); },
  }));
  assert.ok(!asked.includes(a));
  assert.equal(old.state.postTrack.length, 0);
});

test("Primary still exits below $8K liquidity", async () => {
  const a = mkMint(31);
  const state = { ...initial(), open: [held(a, { price: 0.6 })] };
  const r = await cycle(state, now + 60000, async () => ({ rows: [] }), () => ({ ...mock(), quotes: quoteAll({ [a]: { price: 0.6, liq: 7999 } }) }));
  assert.equal(r.state.open.length, 0);
  assert.equal(r.state.closed[0].exit, "Liquidity break");
  assert.equal((r.state.postTrack ?? []).length, 0);
  // Liquidity break keeps priority over the target, as in mark().
  assert.equal(primaryMark(held(a), { ...q, price: 2.5, liq: 7000 }, now).exit, "Liquidity break");
});

test("observe-first leaves 80/85 score floors and counterfactuals unchanged", () => {
  const weak = { ...q, liq: 14000, volume: 6000 };
  assert.equal(scoreCard({ ...weak, wallets: 2 }).threshold, 80);
  assert.equal(scoreCard(weak).threshold, 85);
  assert.equal(gate({ ...weak, wallets: 2 }, risk), 80);
  assert.equal(typeof gate(weak, risk), "string");
  const c = counterfactuals({ peak: 1.5 });
  assert.equal(c.target.toFixed(2), "24.01");
  assert.equal(c.stop.toFixed(2), "-5.40");
  assert.equal(policy.stop, 0.8);
  assert.equal(policy.target, 2);
});

test("quotes() chunks DexScreener /tokens/v1 requests at 30 addresses", async (t) => {
  const ids = Array.from({ length: 65 }, (_, i) => mkMint(100 + i));
  const calls = [];
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const part = String(url).split("/tokens/v1/solana/")[1] ?? "";
    const list = part ? part.split(",") : [];
    return new Response(JSON.stringify(list.map((m) => ({
      chainId: "solana", dexId: "raydium", pairAddress: "p" + m,
      baseToken: { address: m, symbol: "T" }, quoteToken: { symbol: "SOL" },
      priceUsd: "1", marketCap: 11000, liquidity: { usd: 25000 },
      txns: { m5: { buys: 20, sells: 10 }, h1: { buys: 40, sells: 20 } },
      volume: { h1: 19000 }, priceChange: { m5: 5, h1: 30 }, pairCreatedAt: now - 3600000,
    }))), { status: 200, headers: { "content-type": "application/json" } });
  };
  const api = providers(() => {});
  const out = await api.quotes(ids);
  const v1 = calls.filter((u) => u.includes("/tokens/v1/solana/"));
  assert.equal(v1.length, 3);
  assert.ok(v1.every((u) => u.split("/tokens/v1/solana/")[1].split(",").length <= 30));
  assert.equal(ids.filter((m) => out[m]).length, 65);
});

test("uncapped Primary: a stale open position warns and stays open but does not block a new entry", async () => {
  const gone = mkMint(41);
  const state = { ...initial(), open: [held(gone, { symbol: "GONE" })] };
  const r = await cycle(state, now, batch, () => ({
    ...mock(),
    // The held token has no quote; the new candidate quotes normally.
    quotes: async (mints) => Object.fromEntries(mints.filter((m) => m !== gone).map((m) => [m, { ...q, mint: m }])),
  }));
  const stalePos = r.state.open.find((x) => x.mint === gone);
  assert.ok(stalePos, "stale position stays open");
  assert.equal(stalePos.stale, true);
  assert.ok(!r.state.closed.some((x) => x.mint === gone), "stale position does not exit");
  assert.ok(r.state.issues.some((x) => x.startsWith("Quote GONE")), "missing quote is still logged");
  assert.ok(r.state.open.some((x) => x.mint === mint), "new candidate opens despite the stale position");
  assert.ok(!r.log.some((x) => x.reason === "Missing position price"));
});
