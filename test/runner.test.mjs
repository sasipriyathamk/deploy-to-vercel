import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { scanRunner, scanRunners, runnerSignal, runnerReport } from "../src/lib/research/runner.mjs";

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
test("closed lock can trigger once, review excluded and only subsequent marks count",async()=>{
 const pg=new PGlite();
 try {
 const ddl=readFileSync("db/migrations/0079_runner_shadow.sql","utf8");
 await pg.exec(ddl+ddl+`
 create table keel_candidates(mint text,lock_id bigint,symbol text,source text,locked_at timestamptz);
 create table keel_research_memory(mint text,lock_id bigint,snapshot jsonb,observed_at timestamptz,sample_no int);
 create table token_score_history(mint text,observed_at timestamptz,source text,id int,price_usd float8,mcap_usd float8,liq_usd float8,confidence int,momentum int,buy_pressure float8);
 create table diamond_market_samples(mint text,observed_at timestamptz,price float8,mc float8,liq float8,buys int,sells int,vol5 float8,vol60 float8);
 insert into keel_candidates values ('a',1,'A','tracked',now()-interval '5 days'),('b',2,'B','sniper_source',now());
 insert into token_score_history values ('a',now()-interval '1 minute','rank',1,1,50000,15000,85,85,null);
 insert into diamond_market_samples values ('a',now()-interval '2 minutes',100,50000,15000,1,1,2,12);`);
 const query=async(sql,args)=>(await pg.query(sql,args)).rows;
 await scanRunners(query); await scanRunners(query);
 const rows=await query(runnerReport);
 assert.equal(rows.length,1);assert.equal(rows[0].entry,null);
 await pg.exec("insert into diamond_market_samples(mint,observed_at,price) values ('a',now(),2)");
 const [mark]=await query(runnerReport);
 assert.equal(mark.peak,2);assert.equal(mark.entry,2);
 assert.equal((await query("select * from keel_runner_shadow")).length,1);
 } finally {await pg.close()}
});
