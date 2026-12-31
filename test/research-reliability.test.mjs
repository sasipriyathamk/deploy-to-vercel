import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { types } from "@neondatabase/serverless";
import { candidateQuotes } from "../src/lib/agent-coverage.mjs";
import { parseReviewResponse, providers } from "../src/lib/providers.mjs";
import { queueRejections, settleDelayed, delayedCoverage, expireWaiting } from "../src/lib/research/delayed.mjs";
import { scheduleResearch, solReference } from "../src/lib/research/scheduler.mjs";
import { observation, recentMemory, watch } from "../src/lib/research/memory.mjs";

const db = new PGlite();
const query = async (s,a) => (await db.query(s,a)).rows;
const mint = "A".repeat(44), at = 1798317797959, id = String((at-60000)*1000);
const market = { mint, pair:"one", mc:30000, price:1, liq:14000, buys:20, sells:10,
  change:5, hour:20, age:12, volume:18000 };
const row = { mint,id, price:1,liq:13000 };
const signal = new AbortController().signal;

before(async ()=>{
  await db.exec(`
    create table conf80_locks(mint text, locked_at timestamptz, symbol text, entry_liq_usd float8,entry_price_usd float8);
    create table wallets(address text,enabled boolean,created_at timestamptz,role text);
    create table raw_events(mint text,wallet text,err boolean,side text,ingested_at timestamptz,block_time timestamptz);
    create schema pipzo;
    create table pipzo.selected_wallets(address text,enabled boolean);

  `);
  for (const file of ["0073_agent","0074_agent_intake","0076_keel_research_episodes",
    "0077_keel_research_runtime","0078_keel_research_memory","0078_keel_research_memory"])
    await db.exec(readFileSync("db/migrations/"+file+".sql","utf8"));
});
beforeEach(async ()=>{
  await db.exec(`truncate conf80_locks,raw_events,wallets,keel_candidates,keel_research_memory,
    keel_research_daily,keel_research_episodes,keel_research_delayed;
    update keel_research_control set paused=false,owner=null,lease_until=null,last_error=null`);
});
after(()=>db.close());

test("Neon Date precision survives enqueue, repeated enqueue and exact horizon settlement", async ()=>{
  const rejection = types.getTypeParser(1184)("2026-12-26 20:43:17.959+00");
  assert.equal(+rejection,at);
  assert.notEqual(Date.parse(rejection),at);
  const [episode] = await query(`insert into keel_research_episodes
    (mint,lock_id,locked_at,portfolio,source,status,reason,checked_at,ai_status,rejection_at,policy_version)
    values ($1,$2,$3,'A','tracked','Rejected','Thin liquidity',$4,'not_requested',$4,'keel-research-6.1') returning *`,
    [mint,id,new Date(at-60000),rejection]);
  assert.equal((await delayedCoverage(query)).unqueued,1);
  for(let i=0;i<2;i++) await queueRejections(query,[episode],market,at);
  const [saved] = await query("select * from keel_research_delayed");
  assert.equal(+saved.next_due,at+900000);
  const api = {quotes:async()=>({[mint]:{...market,price:1.5}})};
  await settleDelayed(query,api,()=>at+899999);
  assert.equal((await delayedCoverage(query)).horizons.length,0);
  await settleDelayed(query,api,()=>at+900000);
  const [after] = await query("select * from keel_research_delayed");
  assert.equal(after.outcomes[15].return,.5);
  assert.equal(after.outcomes[15].target,at+900000);
  assert.equal(+after.next_due,at+3600000);
  assert.equal((await delayedCoverage(query)).queued,1);
});
test("incomplete and swept expiries have explicit missing outcomes, never invented returns",async()=>{
  const [episode] = await query(`insert into keel_research_episodes
    (mint,lock_id,locked_at,portfolio,source,status,reason,checked_at,ai_status,rejection_at,policy_version)
    values ($1,$2,$3,'A','tracked','Rejected','Incomplete quote',$4,'not_requested',$4,'keel-research-6.1'),
      ($1,$2,$3,'C','tracked','Wait','Weak buy flow',$4,'not_requested',null,null) returning *`,
    [mint,id,new Date(at-60000),new Date(at)]);
  await queueRejections(query,[episode],{...market,used_cache:true},at);
  await expireWaiting(query);
  const coverage=await delayedCoverage(query);
  assert.equal(coverage.queued,2);
  assert.equal(coverage.policy_version,"keel-research-6.1");
  for(const table of ["keel_research_delayed","keel_research_episodes"]){
    const versions=await query("select distinct policy_version from "+table);
    assert.deepEqual(versions,[{policy_version:"keel-research-6.1"}]);
  }
  assert.equal(coverage.missing_anchor,2);
  assert.equal(coverage.horizons.length,7);
  assert.ok(coverage.horizons.every(x=>x.n===2 && x.status==="missing_anchor"));
});
test("age alone triggers a same-pair fallback and preserves the original price",async()=>{
  const quotes = {[mint]:{...market,age:NaN}};
  const result=await candidateQuotes([row],quotes,{},{
    secondary:async()=>({...market,price:15}),
    cached:async()=>assert.fail("already repaired"),
  },at);
  assert.equal(result.get(mint).age,12);
  assert.equal(result.get(mint).price,1);
  assert.equal(result.get(mint).field_sources.age,"geckoterminal");
});
test("direct SOLX pool age uses the decision clock and never trusts a different pool or mint", async t=>{
  const pair="5oLoQbZazehjM6u6qZSCCqxFko9i5PkuSYVhPV7tCTLn";
  const token="94ngX9LqbPRn5Egf1AA2sHp4FHGv1Mjkxd5pT6FPpump";
  const data={attributes:{address:pair,pool_created_at:"2026-12-27T02:37:10Z"},
    relationships:{base_token:{data:{id:"solana_"+token}}}};
  let request, limited=false;
  t.mock.method(globalThis,"fetch", async url=>{
    request=url;
    return limited ? new Response(null,{status:429}) : Response.json({data});
  });
  const api=providers(()=>{},null,()=>assert.fail("age must not trigger DB calls"));
  const read=async()=> (await candidateQuotes([{mint:token}],{
    [token]:{...market,mint:token,pair,age:null}
  },{},api,Date.parse("2026-12-27T02:38:16.583Z"))).get(token);
  const found=await read();
  assert.ok(request.endsWith("/solana/pools/"+pair));
  assert.equal(found.age,1);
  assert.equal(found.field_sources.age,"geckoterminal");
  assert.equal(found.used_cache,false);
  assert.deepEqual(found.missing_fields,[]);
  data.attributes.address="other";
  assert.deepEqual((await read()).missing_fields,["age"]);
  data.attributes.address=pair;
  data.relationships.base_token.data.id="solana_other";
  assert.deepEqual((await read()).missing_fields,["age"]);
  data.relationships.base_token.data.id="solana_"+token;
  data.attributes.pool_created_at="2026-12-27T02:38:17Z";
  assert.deepEqual((await read()).missing_fields,["age"]);
  limited=true;
  const unavailable=await read();
  assert.equal(unavailable.secondary_error,"RATE_LIMIT");
  assert.equal(unavailable.used_cache,false);
  assert.ok(unavailable.missing_fields.includes("age"));
});
test("SOL ticker checks exchange time, stale caches, invalid prices and failures",async t=>{
  let time=at-1000, price="99.21";
  t.mock.method(globalThis,"fetch",async url=>url.includes("dexscreener")
    ? Response.json([],{headers:{age:"45"}})
    : Response.json({price,time:new Date(time).toISOString()}));
  assert.deepEqual(await solReference(signal,()=>at),{solSource:"coinbase",solObservedAt:time,solUsdMicros:99210000});
  time=at-9000;
  assert.equal((await solReference(signal,()=>at)).solError,"ticker_stale");
  time=at+100;
  assert.equal((await solReference(signal,()=>at)).solError,"ticker_stale");
  price="0";
  assert.equal((await solReference(signal,()=>at)).solError,"ticker_price");
});
test("structured text blocks and objects work, ambiguous replies and placeholders fail closed",()=>{
  const ok={action:"WAIT",reason:"Volume is falling",risk:"Liquidity below $9K"};
  assert.deepEqual(parseReviewResponse(ok),ok);
  assert.deepEqual(parseReviewResponse([{type:"text",text:JSON.stringify(ok)}]),ok);
  for(const bad of [{...ok,action:"BUY"},{...ok,risk:"risk"},{...ok,trade:true},
    "refusal "+JSON.stringify(ok),[{type:"refusal",text:JSON.stringify(ok)}]])
    assert.throws(()=>parseReviewResponse(bad));
});
test("a length stop or refusal cannot authorize an otherwise valid review",async t=>{
  const parsed={action:"SUPPORT",reason:"Buying exceeds selling",risk:"Depth below $12K"};
  let choice;
  t.mock.method(globalThis,"fetch",async()=>Response.json({choices:[choice]}));
  const think=()=>providers(()=>{},null,async sql=>sql.includes("INSERT INTO provider_daily_admissions")?[{admitted:1}]:[]).think(market,{researchKey:"test"});
  for(choice of [{finish_reason:"length",message:{parsed}},{message:{parsed,refusal:"no"}}])
    assert.equal(await think(),null);
  choice={finish_reason:"stop",message:{parsed}};
  assert.equal((await think()).action,"SUPPORT");
});

test("adaptive observation reacts to improving flow and resets across pools",()=>{
  const a=observation(row,market,at);
  const prev={...row,snapshot:a.snapshot,sample_no:1};
  const b=observation(prev,{...market,liq:15400,volume:21600,price:1.2,buys:30},at+60000);
  assert.equal(+b.next_due,at+120000);
  assert.equal(b.snapshot.depthDelta,10);
  assert.equal(b.snapshot.volumeDelta,20);
  assert.equal(b.snapshot.fromLockPct,20);
  assert.equal(b.snapshot.improvingStreak,1);
  const c=observation({...prev,snapshot:b.snapshot,sample_no:2},{...market,price:.9},at+120000);
  assert.equal(c.snapshot.drawdownPct,-25);
  assert.equal(c.snapshot.improvingStreak,0);
  assert.equal(+c.next_due,at+420000);
  const switched=observation(prev,{...market,pair:"other",price:.7},at+60000);
  assert.equal(switched.snapshot.depthDelta,null);
  assert.equal(switched.snapshot.drawdownPct,0);
  assert.equal(+observation(prev,{...market,age:3},at).next_due,at+420000);
  assert.equal(+observation({...prev,reason:"Score 80 below entry"},market,at).next_due,at+120000);
  assert.equal(observation(prev,{...market,liq:4900},at).next_due,null);
  assert.equal(observation({...prev,sample_no:23},market,at).next_due,null);
  assert.equal(observation(prev,market,at+89*60000).next_due,null);
});
test("one fast provider retry, then backoff without treating cache as a new quote",()=>{
  const a=observation(row,undefined,at,"TIMEOUT");
  assert.equal(a.snapshot.blocker,"TIMEOUT");
  assert.equal(+a.next_due,at+60000);
  const b=observation({...row,snapshot:a.snapshot,sample_no:1},{...market,used_cache:true},at+60000);
  assert.equal(b.snapshot.price,null);
  assert.equal(+b.next_due,at+360000);
});
test("pre-intake observer samples tracked locks only, dedupes and never creates paper entries",async()=>{
  await db.exec(`
    insert into wallets values ('w',true,'epoch',null),('s',true,'epoch','sniper_source');
    insert into conf80_locks select m,now()-interval '1 minute','token',13000,1
      from unnest(array['${mint}','special','late','held','done']) m;
    insert into raw_events select mint,case when mint='special' then 's' else 'w' end,false,'buy',
      case when mint='late' then now() else 'epoch' end,'epoch' from conf80_locks;
    insert into keel_candidates(mint,lock_id,locked_at,source,status)
      select mint,(extract(epoch from locked_at)*1000000)::bigint,locked_at,'tracked',
        case when mint='held' then 'Review' else 'Expired' end from conf80_locks where mint in ('held','done')`);
  let calls=0;
  const api={quotes:async ids=>{calls++;assert.deepEqual(ids,[mint]);return {[mint]:market}}};
  await watch({query,signal},api);
  await watch({query,signal},api);
  assert.equal(calls,1);
  assert.equal((await recentMemory(query)).length,1);
  await db.exec("update keel_research_memory set observed_at=now()-interval '2 minutes',next_due=now()");
  const lockId=(await recentMemory(query))[0].lock_id;
  await watch({query,signal},api,Date.now,{at:Date.now(),log:[{facts:{...market,lockId,source:"tracked",price:2}}]});
  assert.equal(calls,1);
  const samples=await recentMemory(query);
  assert.equal(samples.length,2);
  assert.equal(samples[0].snapshot.version,1);
  assert.equal(samples[0].snapshot.policy_version,"keel-research-6.1");
  assert.equal(samples[0].snapshot.fromLockPct,100);
  assert.equal((await query("select * from keel_candidates")).length,2);
  assert.equal((await query("select * from keel_research_episodes")).length,0);
});
test("observation-only ticks preserve the Primary-linked heartbeat and obey both switches and budget",async()=>{
  const id=randomUUID();
  let samples=0,cycles=0;
  const opts={enabled:true,memory:true,connect:()=>query,defer:f=>f(),
    worker:async()=>{cycles++},sample:async()=>{samples++}};
  await scheduleResearch({id},opts);
  await scheduleResearch({watchOnly:true},opts);
  assert.equal((await query("select last_cycle from keel_research_control"))[0].last_cycle,id);
  await scheduleResearch({watchOnly:true},{...opts,memory:false});
  await scheduleResearch({watchOnly:true},{...opts,enabled:false});
  await db.exec("update keel_research_control set paused=true");
  await scheduleResearch({watchOnly:true},opts);
  await db.exec("update keel_research_control set paused=false;update keel_research_daily set estimated_bytes=249999999");
  await scheduleResearch({watchOnly:true},opts);
  assert.equal((await query("select budget_paused from keel_research_daily"))[0].budget_paused,true);
  assert.equal(cycles,1);
  assert.equal(samples,2);
});

test("watch failure clears on success without replacing the linked cycle timestamp", async()=>{
  const opts={enabled:true,memory:true,connect:()=>query,defer:f=>f(),worker:async()=>{},sample:async()=>{}};
  await scheduleResearch({id:randomUUID()},opts);
  const read=async()=> (await query("select last_cycle,last_run,last_error from keel_research_control"))[0];
  const before=await read();
  await scheduleResearch({watchOnly:true},{...opts,sample:async()=>{throw Error("temporary")}});
  assert.equal((await read()).last_error,"worker_error");
  await scheduleResearch({watchOnly:true},opts);
  assert.deepEqual(await read(),before);
  assert.equal((await read()).last_error,null);
});

test("legacy rejections stay unversioned, unqueued and outside active coverage",async()=>{
  const [legacy]=await query(`insert into keel_research_episodes
    (mint,lock_id,locked_at,portfolio,source,status,reason,checked_at,ai_status,rejection_at)
    values ($1,$2,$3,'A','tracked','Rejected','Thin liquidity',$4,'not_requested',$4) returning *`,
    [mint,id,new Date(at-60000),new Date(at)]);
  await db.exec(readFileSync("db/migrations/0078_keel_research_memory.sql","utf8"));
  await queueRejections(query,[legacy],market,at);
  await expireWaiting(query);
  assert.equal((await query("select policy_version from keel_research_episodes"))[0].policy_version,null);
  assert.equal((await query("select * from keel_research_delayed")).length,0);
  assert.equal((await delayedCoverage(query)).rejected,0);
});
