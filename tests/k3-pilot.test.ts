import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it, vi } from "vitest";
import { DAY, checkpointSql, pilotConfig, runK3 } from "@/lib/k3";
import type { AppDb } from "@/lib/db";

const start = Date.UTC(2026,11,28);
const iso=(ms:number)=>new Date(ms).toISOString();
const env={VERCEL_ENV:"production",KEEL_K3_ENABLED:"1",KEEL_K3_START_UTC:iso(start),
  KEEL_K3_BUDGET_AS_OF:iso(start),KEEL_K3_PROJECTED_MONTH_USD:"55"};

it("defaults off and never reaches the DB from preview or a disabled tick",async()=>{
  const db = new Proxy({},{get(){throw Error("unexpected access");}}) as AppDb;
  await runK3(db,{});
  expect(pilotConfig({...env,VERCEL_ENV:"preview"},start)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_ENABLED:"0"},start)).toBeNull();
});
it("requires a fresh budget, stops at 72 hours and only permits tighter limits",()=>{
  expect(pilotConfig(env,start-1)).toBeNull();
  expect(pilotConfig(env,start)?.rows).toBe(8000);
  expect(pilotConfig(env,start+3*DAY-1)?.rows).toBe(8000);
  expect(pilotConfig({...env,KEEL_K3_ATTESTED_AT:iso(start-DAY)},start+2*DAY)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_BUDGET_AS_OF:iso(start+3*DAY)},start+3*DAY)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"60.01"},start)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_MAX_ROWS:"100000"},start)?.rows).toBe(8000);
  expect(pilotConfig({...env,KEEL_K3_MAX_BYTES:"1535"},start)?.rows).toBe(1);
  expect(pilotConfig({...env,KEEL_K3_MAX_BYTES:"0"},start)).toBeNull();
});
it("lets KEEL_K3_BUDGET_CAP_USD raise the projected-month ceiling up to 150",()=>{
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"96",KEEL_K3_BUDGET_CAP_USD:"120"},start)?.rows).toBe(8000);
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"121",KEEL_K3_BUDGET_CAP_USD:"120"},start)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"55",KEEL_K3_BUDGET_CAP_USD:"200"},start)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"60.01"},start)).toBeNull();
});

it("executes the proposed append-only SQL against local Postgres",async()=>{
  const pg=new PGlite();
  const db=drizzle(pg);
  try {
    await pg.exec(`
      create table tokens(mint text primary key,first_seen_at timestamptz,status text);
      create table conf80_locks(mint text primary key,locked_at timestamptz);
      create table keel_research_daily(day date primary key,estimated_bytes bigint,budget_paused boolean);
      create table capture_snapshots(id int,mint text,completed_at timestamptz);
      create table capture_sources(snapshot_id int,mint text,fetched_at timestamptz,status text,parsed jsonb);
      create table token_score_history(mint text,observed_at timestamptz,source text,price_usd float8,mcap_usd float8,liq_usd float8);
      create table market_cache(cache_key text primary key,payload jsonb,fetched_at timestamptz);
      create table token_checks(mint text,checked_at timestamptz,payload jsonb);
      ${readFileSync("db/proposals/k3-checkpoints.sql","utf8")}
      insert into tokens select 'A'||h,now()-(h+5.5)*interval '1 minute','seen'
        from unnest(array[0,15,60,360,1440]) h;
      insert into token_score_history select mint,now()-interval '5 minutes 30 seconds','rank',1,100,20 from tokens;
      insert into tokens values ('empty',now()-interval '5 minutes 30 seconds','rejected_junk'),
        ('late',now()-interval '5 minutes 30 seconds','seen'),('wrongPool',now()-interval '18 minutes','candidate'),
        ('fdv',now()-interval '5 minutes 30 seconds','rejected_junk'),('stale',now()-interval '5 minutes 30 seconds','seen'),
        ('valid',now()-interval '5 minutes 30 seconds','candidate');
      insert into conf80_locks values ('A0',now()),('A60',now()-interval '8 minutes');
      insert into token_score_history values ('late',now(),'rank',1,2,3),('empty',now()-interval '2 minutes','info',1,2,3);
      insert into k3_checkpoints select mint,first_seen_at,0,first_seen_at,now(),status,false,'other','jupiter','fdv',1,200,3
        from tokens where mint='wrongPool';
      insert into capture_snapshots values(1,'fdv',now()),(2,'wrongPool',now());
      insert into capture_sources select id,mint,now()-interval '2 minutes','ok',
        '{"pool_address":"pool","price_usd":2,"mcap_usd":200,"cap_origin":"jupiter.fdv"}'::jsonb from capture_snapshots;
      insert into token_checks select mint,now(),jsonb_build_object('snap',jsonb_build_object(
        'observedAt',to_char(now()-interval '2 minutes','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'priceUsd',1,'mcapUsd',90,'capOrigin','dexscreener.marketCap') ||
        case when mint='stale' then '{"priceObservedAt":"2020-01-01T00:00:00Z"}'::jsonb else '{}'::jsonb end)
        from tokens where mint in ('stale','valid');
    `);
    const run=async(limit:number)=>(await db.execute(checkpointSql(iso(Date.now()-2*DAY),limit))).rows[0];
    expect(await run(8)).toMatchObject({inserted:0});
    await pg.exec("insert into keel_research_daily values(current_date,240000001,false)");
    expect(await run(8)).toMatchObject({inserted:0});
    await pg.exec("update keel_research_daily set estimated_bytes=0,budget_paused=true");
    expect(await run(8)).toMatchObject({inserted:0});
    await pg.exec("update keel_research_daily set budget_paused=false");
    expect(await run(3)).toMatchObject({inserted:2});
    expect(await run(3)).toMatchObject({inserted:0});
    // Use the same transaction + advisory lock as the cron callback.
    const now=Date.now();
    const log=vi.spyOn(console,"info").mockImplementation(()=>{});
    try {
      await runK3(db as unknown as AppDb,{...env,KEEL_K3_START_UTC:iso(now-now%DAY-DAY),
        KEEL_K3_BUDGET_AS_OF:iso(now), KEEL_K3_MAX_ROWS:"8"});
      expect(log).toHaveBeenCalledWith("[K3]",expect.objectContaining({inserted:5}));
    } finally {log.mockRestore();}
    expect(await run(20)).toMatchObject({inserted:0});
    await pg.exec(`
      insert into tokens values ('cached',now()-interval '5 minutes 30 seconds','seen');
      insert into market_cache select 'dex:cached',payload->'snap',now() from token_checks where mint='valid';
    `);
    expect(await run(20)).toMatchObject({inserted:1});
    const rows=(await pg.query<{mint:string}>("select * from k3_checkpoints")).rows;
    expect(rows).toHaveLength(9);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({mint:"fdv",cap_origin:"fdv",provider:"jupiter"}),
      expect.objectContaining({mint:"A0",locked_by_observation:false}),
      expect.objectContaining({mint:"A60",locked_by_observation:true}),
      expect.objectContaining({mint:"valid",provider:"dexscreener"})
    ]));
    expect(rows.map(r=>r.mint).sort()).toEqual(["A0","A1440","A15","A360","A60","cached","fdv","valid","wrongPool"]);
    const opened=iso(Date.now()-2*DAY);
    await pg.exec(`insert into tokens values ('${mint}',now()-interval '4 minutes','seen');
      insert into token_score_history values ('${mint}',now(),'rank',1,2,3);`);
    expect(await run(30)).toMatchObject({inserted:0}); // still open
    expect((await db.execute(claimSql(opened,30))).rows).toHaveLength(1);
    expect((await db.execute(claimSql(opened,30))).rows).toHaveLength(0);
    const q={...dexQuote(slot,[pair])!,stamp:iso(Date.now()-1000)};
    expect((await db.execute(liveSql(opened,30,[{...q,stamp:iso(Date.now()-360000)}]))).rows).toHaveLength(0);
    expect((await db.execute(liveSql(opened,30,[q]))).rows).toHaveLength(1);
    expect((await db.execute(liveSql(opened,30,[q]))).rows).toHaveLength(0);
    const coverage=readFileSync("db/proposals/k3-coverage.sql","utf8");
    expect((await pg.query(coverage,[opened])).rows[0]).toMatchObject({coverage_pass:false});
    await pg.exec("insert into k3_dex_ticks values(now(),'429',now()+interval '1 hour');insert into tokens values('new',now(),'seen')");
    expect((await db.execute(claimSql(opened,30))).rows).toHaveLength(0);
    // A disjoint completed pilot with 6/10 slots and one matching pair out of two.
    await pg.exec(`
      insert into tokens select m,now()-interval '5 days','seen' from (values ('one'),('two')) x(m);
      insert into k3_checkpoints
        select mint,first_seen_at,h,first_seen_at+h*interval '1 minute',now(),status,false,
          case when mint='two' and h=60 then 'changed' else 'original' end,
          'dexscreener','fdv',1,2,3 from tokens cross join (values(0),(15),(60)) x(h)
        where mint in ('one','two');
    `);
    const past=iso(Date.now()-6*DAY);
    const accepted=(await pg.query<{pairs:number;coverage_pass:boolean}>(coverage,[past])).rows[0];
    expect(Number(accepted.pairs)).toBe(1);
    expect(accepted.coverage_pass).toBe(true);
    await pg.exec("insert into tokens values ('unobserved',now()-interval '5 days','seen')");
    expect((await pg.query(coverage,[past])).rows[0]).toMatchObject({coverage_pass:false});
  } finally {await pg.close();}
},30000);

import { dexQuote,liveBatches } from "@/lib/k3-dex";
import { claimSql,liveSql } from "@/lib/k3";
const mint="A".repeat(43),pool="B".repeat(43);
const slot={mint,pool,deadline:iso(Date.now()+600000),minutes:0};
const pair={chainId:"solana",baseToken:{address:mint},pairAddress:pool,priceUsd:"1.5",fdv:500,liquidity:{usd:30}};
it("uses exact pool/base/chain, distinguishes FDV and chooses deepest at T0",()=>{
  const deeper={...pair,pairAddress:mint,marketCap:300,liquidity:{usd:50}};
  expect(dexQuote(slot,[deeper,pair])).toMatchObject({pool,origin:"fdv",price:1.5});
  expect(dexQuote({...slot,pool:null},[pair,deeper])).toMatchObject({pool:mint,origin:"marketCap"});
  expect(dexQuote(slot,[deeper,{...pair,chainId:"eth"},{...pair,priceUsd:"0"},{...pair,baseToken:{address:pool}}])).toBeUndefined();
});
it("limits requests, refuses closed windows and stops on a single 429",async()=>{
  const alphabet="ABCDEFGHJK";
  const batch=Array.from({length:75},(_,i)=>({...slot,mint:mint.slice(0,40)+alphabet[Math.floor(i/8)]+alphabet[i%8]}));
  const request=vi.fn(async(_url:RequestInfo|URL)=>Response.json([]));
  expect((await liveBatches(batch,request)).calls).toBe(2);
  for(const [url] of request.mock.calls) expect(String(url).split('/').pop()?.split(',')).toHaveLength(30);
  expect((await liveBatches([{...slot,deadline:iso(1)}],request)).calls).toBe(0);
  expect(await liveBatches(batch,async()=>new Response(null,{status:429,headers:{"retry-after":"600"}}))).toMatchObject({calls:1,cooldown:600});
  expect((await liveBatches([slot],async()=>{throw Error("timeout")})).quotes).toEqual([]);
});
