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
  expect(pilotConfig(env,start+DAY)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_BUDGET_AS_OF:iso(start+3*DAY)},start+3*DAY)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_PROJECTED_MONTH_USD:"60.01"},start)).toBeNull();
  expect(pilotConfig({...env,KEEL_K3_MAX_ROWS:"100000"},start)?.rows).toBe(8000);
  expect(pilotConfig({...env,KEEL_K3_MAX_BYTES:"1535"},start)?.rows).toBe(1);
  expect(pilotConfig({...env,KEEL_K3_MAX_BYTES:"0"},start)).toBeNull();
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
      insert into tokens select 'A'||h,now()-(h+3)*interval '1 minute','seen'
        from unnest(array[0,15,60,360,1440]) h;
      insert into token_score_history select mint,now()-interval '3 minutes','rank',1,100,20 from tokens;
      insert into tokens values ('empty',now()-interval '3 minutes','rejected_junk'),
        ('late',now()-interval '3 minutes','seen'),('wrongPool',now()-interval '18 minutes','candidate'),
        ('fdv',now()-interval '3 minutes','rejected_junk'),('stale',now()-interval '3 minutes','seen'),
        ('valid',now()-interval '3 minutes','candidate');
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
      insert into tokens values ('cached',now()-interval '3 minutes','seen');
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
  } finally {await pg.close();}
},30000);
