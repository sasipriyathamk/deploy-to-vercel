import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { scanRunner, scanRunners, runnerSignal, runnerReport, settleRunners } from "../src/lib/research/runner.mjs";

const now=1800000000000;
const q={at:now,price:11,liq:8500,mc:20000,source:"rank"};
const rank={...q,mom:85,conf:86};
const history=[[now-300000,20],[now-240000,14],[now-180000,18],[now-120000,10],[now-60000,9]];
test("independent paths and optional waves",()=>{
  assert.deepEqual(runnerSignal(q,rank,[],now).reasons,["Momentum"]);
  assert.deepEqual(runnerSignal({...q,flow:.6,vol5:10,vol60:80},null,[],now).reasons,["Demand"]);
  const recovery=runnerSignal({...q,flow:.54},null,history,now);
  assert.deepEqual(recovery.reasons,["Recovery"]);
  assert.equal(recovery.waves,1);
  assert.equal(runnerSignal(q,null,history,now),null);
});
test("no future, stale, below-floor or cross-gap confirmation",()=>{
  for(const patch of [{at:now+1},{at:now-600001},{liq:8499},{mc:10999},{mc:600001},{price:null}])
    assert.equal(runnerSignal({...q,...patch},rank,[],now),null);
  for(const at of [now+1,now-900001]) assert.equal(runnerSignal(q,{...rank,at},[],now),null);
  assert.equal(runnerSignal({...q,flow:.55},null,history.map(([t,p])=>[t-1000000,p]),now),null);
});
test("latest market wins even when thin, incomplete market can fall back",()=>{
  const row={rank:{...rank,at:now-100},memory:{...q,liq:50}};
  assert.equal(scanRunner(row,now).evidence.wait,"Thin liquidity");
  row.memory.mc=null;
  assert.equal(scanRunner(row,now).triggered,true);
});
test("previous locks can trigger once, sources separated and only subsequent marks count",async()=>{
 const pg=new PGlite();
 try {
 const ddl=readFileSync("db/migrations/0079_runner_shadow.sql","utf8");
 await pg.exec(ddl+ddl+`
 create schema pipzo;
 create table pipzo.selected_wallets(address text,enabled boolean);
 create table wallets(address text,role text,enabled boolean,created_at timestamptz);
 create table raw_events(wallet text,mint text,err boolean,side text,ingested_at timestamptz,block_time timestamptz);
 create table conf80_locks(mint text,locked_at timestamptz,symbol text);
 create table keel_candidates(mint text,lock_id bigint,symbol text,source text,locked_at timestamptz);
 create table keel_research_memory(mint text,lock_id bigint,snapshot jsonb,observed_at timestamptz,sample_no int);
 create table token_score_history(mint text,observed_at timestamptz,source text,id int,price_usd float8,mcap_usd float8,liq_usd float8,confidence int,momentum int,buy_pressure float8);
 create table diamond_market_samples(mint text,observed_at timestamptz,price float8,mc float8,liq float8,buys int,sells int,vol5 float8,vol60 float8);
 insert into keel_candidates values ('a',1,'A','tracked',now()-interval '5 days'),('b',2,'B','sniper_source',now()-interval '1 day');
 insert into conf80_locks select mint,locked_at,symbol from keel_candidates;
 update keel_candidates set lock_id=(extract(epoch from locked_at)*1000000)::bigint;
 insert into token_score_history values ('a',now()-interval '1 minute','rank',1,1,50000,15000,85,85,null);
 insert into diamond_market_samples values ('a',now()-interval '2 minutes',100,50000,15000,1,1,2,12);`);
 const query=async(sql,args)=>(await pg.query(sql,args)).rows;
 await scanRunners(query); await scanRunners(query);
 const rows=await query(runnerReport);
 assert.equal(rows.length,1);assert.equal(rows[0].entry,null);
 await pg.exec("update keel_runner_shadow set signal_at=now()-interval '30 seconds'; insert into diamond_market_samples(mint,observed_at,price,mc) values ('a',now()-interval '25 seconds',2,42000)");
 await query(settleRunners);
 const [mark]=await query(runnerReport);
 assert.equal(mark.peak,2);assert.equal(mark.entry,2);
 assert.equal((await query("select * from keel_runner_shadow")).length,1);
 await pg.exec(`
 insert into wallets values ('w','normal',true,now()-interval '10 days'),('s','sniper_source',true,now()-interval '10 days');
 insert into conf80_locks select m,now()-interval '5 days',m from unnest(array['old','late','sniper','unknown']) m;
 insert into raw_events select case when symbol='sniper' then 's' else 'w' end,mint,false,'buy',
 locked_at+case when symbol='late' then interval '1 second' else interval '-1 second' end,locked_at
 from conf80_locks where symbol in ('old','late','sniper');
 insert into token_score_history select mint,now()-interval '1 minute','rank',2,1,50000,15000,85,85,null from conf80_locks;
 `);
 await scanRunners(query);
 const legacy=(await query("select * from keel_runner_shadow where mint!='a'"));
 assert.deepEqual(legacy.map(x=>x.mint).sort(),['b','old','sniper']);
 assert.equal(legacy.find(x=>x.mint==='old').evidence.historical,true);
 const labels=Object.fromEntries((await query(runnerReport)).map(x=>[x.mint,x.source]));
 assert.deepEqual(labels,{a:'tracked',b:'sniper_source',old:'tracked',sniper:'sniper_source'});
 await pg.exec("update keel_runner_shadow set signal_at=now()-interval '30 seconds' where mint='old'; insert into token_score_history values ('old',now()-interval '25 seconds','rank',3,2,50000,15000,85,85,null)");
 await query(settleRunners);
 assert.equal((await query(runnerReport)).find(x=>x.mint==='old').fill_source,'rank');
 assert.equal((await query('select * from keel_candidates')).length,2);
 await pg.exec("insert into diamond_market_samples(mint,observed_at,price) values ('a',now()-interval '10 seconds',4.5),('old',now()-interval '10 seconds',4)");
 await pg.exec("insert into diamond_market_samples(mint,observed_at,price) values ('a',now(),1),('old',now(),8)");
 await query(settleRunners); await query(settleRunners);
 const results=await query(runnerReport);
 const win=results.find(x=>x.mint==='a');
 assert.equal(win.entry_mc,42000);assert.equal(win.latest_mc,null);
 assert.equal(win.exit_price,4.5); assert.equal(win.latest,1);
 assert.equal(win.after_count,1);assert.equal(win.peak,4.5);
 const runner=results.find(x=>x.mint==='old');
 assert.equal(runner.peak,8);assert.equal(runner.after_peak,8);assert.equal(runner.latest,8);
 assert.equal(win.wins,2);assert.equal(win.entries,2);
 assert.equal(results.find(x=>x.mint==='old').exit_price,4);
 assert.equal(results.find(x=>x.mint==='sniper').wins,0);
 } finally {await pg.close()}
});
