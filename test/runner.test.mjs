import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { scanRunner, scanRunners, runnerSignal, runnerReport, runnerWaits, settleRunners } from "../src/lib/research/runner.mjs";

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
 insert into diamond_market_samples values ('b',now()-interval '3 minutes',1,50000,15000,1,3,2,12),('a',now()-interval '2 minutes',100,50000,15000,1,1,2,12);`);
 const query=async(sql,args)=>(await pg.query(sql,args)).rows;
 await scanRunners(query); await scanRunners(query);
 assert.deepEqual((await query(runnerWaits)).map(r=>[r.mint,r.source,r.reason]),[["b","sniper_source","No setup"]]);
 const rows=await query(runnerReport);
 assert.equal(rows.length,1);assert.equal(rows[0].entry,null);
 await pg.exec("update keel_runner_shadow set signal_at=now()-interval '30 seconds' where mint='a'; insert into diamond_market_samples(mint,observed_at,price,mc) values ('a',now()-interval '25 seconds',2,42000)");
 await query(settleRunners);
 const [mark]=await query(runnerReport);
 assert.equal(mark.peak,2);assert.equal(mark.entry,2);
 assert.equal((await query("select * from keel_runner_shadow")).length,2);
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

// Diamond follow-up fill quote.
const D1='Dia1111111111111111111111111111111111111pump', D2='Dia2222222222222222222222222222222222222pump';
async function followupDb() {
  const pg=new PGlite();
  await pg.exec(readFileSync("db/migrations/0079_runner_shadow.sql","utf8")+`
   create table diamond_market_samples(mint text,bucket bigint not null,observed_at timestamptz not null,
     mc float8 not null check(mc>0),price float8,liq float8,vol5 float8,vol60 float8,buys int,sells int,primary key(mint,bucket));
   create table token_score_history(mint text,observed_at timestamptz,source text,id int,price_usd float8,mcap_usd float8,liq_usd float8);
   create table keel_research_memory(mint text,lock_id bigint,snapshot jsonb,observed_at timestamptz,sample_no int);`);
  return pg;
}
const addSignal=(pg,mint,id,age,source,extra={})=>pg.query(
  `insert into keel_runner_shadow(mint,lock_id,symbol,signal_at,evidence) values ($1,$2,$1,now()-$3::interval,$4)`,
  [mint,id,age,JSON.stringify({source,provenance:'tracked',...extra})]);
const pair=(mint,price,mc,liq=20000)=>({chainId:'solana',dexId:'pumpswap',pairAddress:'p'+mint,
  baseToken:{address:mint,symbol:'D'},priceUsd:String(price),marketCap:mc,liquidity:{usd:liq},volume:{h1:5000},txns:{m5:{buys:9,sells:3}}});
const fakeDex=(list,calls)=>async(url)=>{ calls.push(url); return {ok:true,status:200,text:async()=>JSON.stringify(list)}; };

test("diamond follow-up quote fills unfilled diamond signals inside the window, once",async()=>{
 const pg=await followupDb();
 try {
  const query=async(sql,args)=>(await pg.query(sql,args)).rows;
  const { runnerSql } = await import("../src/lib/research/runner.mjs");
  await addSignal(pg,D1,11,'3 minutes','diamond');
  await addSignal(pg,D2,12,'3 minutes','diamond');
  // Existing live-writer sample in the current bucket must not block the follow-up.
  await pg.exec(`insert into diamond_market_samples values ('${D1}',floor(extract(epoch from now())/300)::bigint,now()-interval '40 minutes',30000,1,20000,null,null,null,null)`);
  const calls=[], args=[];
  const q=async(sql,a)=>{ if(sql===runnerSql) return []; if(a) args.push(a); return query(sql,a); };
  const dex=fakeDex([pair(D1,2,44000),pair(D2,5,90000)],calls);
  await scanRunners(q, Date.now, dex);
  assert.equal(calls.length,1);
  assert.match(calls[0],/^https:\/\/api\.dexscreener\.com\/tokens\/v1\/solana\//);
  assert.ok(calls[0].includes(D1) && calls[0].includes(D2));
  const samples=await query("select mint,bucket,price,mc from diamond_market_samples where bucket<0 order by mint");
  assert.deepEqual(samples.map(s=>[s.mint,s.price,s.mc]),[[D1,2,44000],[D2,5,90000]]);
  assert.ok(args.some(a=>a.length===2 && a[1].includes('marketCap')),"fetched bytes passed for budget metering");
  const report=await query(runnerReport);
  for (const [mint,entry,mc] of [[D1,2,44000],[D2,5,90000]]) {
    const r=report.find(x=>x.mint===mint);
    assert.equal(r.entry,entry); assert.equal(r.entry_mc,mc); assert.equal(r.fill_source,'diamond');
  }
  const stamps=await query("select evidence->>'fillQuoteAttemptedAt' stamp from keel_runner_shadow");
  assert.ok(stamps.every(s=>s.stamp));
  // Second tick: no retry.
  await scanRunners(q, Date.now, dex);
  assert.equal(calls.length,1);
  assert.equal((await query("select count(*)::int n from diamond_market_samples where bucket<0"))[0].n,2);
 } finally { await pg.close(); }
});

test("diamond follow-up skips ineligible signals, respects the budget gate and never retries a failed attempt",async()=>{
 const pg=await followupDb();
 try {
  const query=async(sql,args)=>(await pg.query(sql,args)).rows;
  const { runnerSql } = await import("../src/lib/research/runner.mjs");
  const q=async(sql,a)=> sql===runnerSql ? [] : query(sql,a);
  const M=n=>`Skip${n}11111111111111111111111111111111111111pump`.slice(0,43);
  await addSignal(pg,M(1),1,'20 seconds','diamond');
  await addSignal(pg,M(2),2,'9 minutes 40 seconds','diamond');
  await addSignal(pg,M(3),3,'3 minutes','rank');
  await addSignal(pg,M(4),4,'3 minutes','memory');
  await addSignal(pg,M(5),5,'3 minutes','diamond',{entry:1,filled:new Date().toISOString(),fill_source:'rank'});
  const calls=[];
  await scanRunners(q, Date.now, fakeDex([],calls));
  assert.equal(calls.length,0);
  assert.equal((await query("select count(*)::int n from keel_runner_shadow where evidence ? 'fillQuoteAttemptedAt'"))[0].n,0);

  // Budget gate: shadowQuery returns [] without running, so nothing is claimed or fetched.
  const B='Bud1111111111111111111111111111111111111pump';
  await addSignal(pg,B,6,'3 minutes','diamond');
  await scanRunners(async()=>[], Date.now, fakeDex([],calls));
  assert.equal(calls.length,0);
  const stamped=async()=>(await query("select evidence ? 'fillQuoteAttemptedAt' s from keel_runner_shadow where mint=$1",[B]))[0].s;
  assert.equal(await stamped(),false);

  // DexScreener error: attempt stamped, no sample, no retry next tick.
  let errors=0;
  const failing=async()=>{ errors++; throw Error('HTTP 429'); };
  await scanRunners(q, Date.now, failing);
  assert.equal(errors,1);
  assert.equal(await stamped(),true);
  await scanRunners(q, Date.now, failing);
  assert.equal(errors,1);
  assert.equal((await query("select count(*)::int n from diamond_market_samples"))[0].n,0);
  assert.equal((await query("select evidence ? 'entry' e from keel_runner_shadow where mint=$1",[B]))[0].e,false);
 } finally { await pg.close(); }
});
