import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { cacheGet, emptySnapshot, getDexSnapshots, getJupiterPrices, snapshotFromPairs } from "@/lib/market";
import { jupRowFrom, jupiterRows, planFallback, suspectReason } from "@/lib/market-fallback";
import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
import { readCache } from "@/lib/db/repo";
import type { MarketSnapshot } from "@/lib/logic/funnel";

describe("provider cache evidence clocks",()=>{
 it("retains original database timestamp in memory and rejects future records",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  const now=Date.now(), key="clock-fixture",future="future-fixture";
  const spy=vi.spyOn(Date,"now").mockReturnValue(now);
  try{
   await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES
    (${key},'{"price":10}'::jsonb,${new Date(now-89_000)}),
    (${future},'{"price":5}'::jsonb,${new Date(now+1_000)})`);
   expect(await cacheGet(db,key,90_000)).toEqual({price:10});
   expect(await cacheGet(db,future,90_000)).toBeUndefined();
   expect(await readCache(db,future,90_000)).toBeNull();
   spy.mockReturnValue(now+2_000);
   expect(await cacheGet(db,key,90_000)).toBeUndefined();
  }finally{spy.mockRestore();await pg.close();}
 },120000);
 it("malformed/partial responses never write absence; valid empty negative lasts only 2m; exact match preserved",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  vi.stubEnv("JUPITER_API_KEY","");const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
  const m1="FixtureM1",m2="FixtureM2",m3="FixtureM3",m4="FixtureM4";
  try{
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({error:"invalid"})));
    expect((await jupiterRows(db,[m1],Date.now()+10_000)).has(m1)).toBe(false);
    expect((await pg.query("SELECT cache_key FROM market_cache WHERE cache_key='jupq:FixtureM1'")).rows).toEqual([]);
    fetch.mockResolvedValueOnce(new Response(JSON.stringify([{id:m2,mcap:20000,usdPrice:0.02}])));
    const partial=await jupiterRows(db,[m1,m2],Date.now()+10_000);
    expect(partial.has(m1)).toBe(false);expect(partial.get(m2)?.mcap).toBe(20000);
    fetch.mockResolvedValueOnce(new Response("[]"));
    expect((await jupiterRows(db,[m3],Date.now()+10_000)).get(m3)).toBeNull();
    expect((await pg.query("SELECT payload->>'verifiedAbsence' AS verified FROM market_cache WHERE cache_key='jupq:FixtureM3'")).rows).toEqual([{verified:"true"}]);
    const calls=fetch.mock.calls.length;
    expect((await jupiterRows(db,[m3],Date.now()+10_000)).get(m3)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(calls);
    const staleAt=new Date(Date.now()-121_000);
    await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at)
      VALUES (${"jupq:"+m4},${JSON.stringify({none:true,verifiedAbsence:true,at:staleAt.toISOString()})}::jsonb,${staleAt})`);
    fetch.mockResolvedValueOnce(new Response(JSON.stringify([{id:m4,mcap:33000,usdPrice:0.03}])));
    expect((await jupiterRows(db,[m4],Date.now()+10_000)).get(m4)?.mcap).toBe(33000);
    expect(fetch).toHaveBeenCalledTimes(calls+1);
  }finally{vi.unstubAllEnvs();vi.unstubAllGlobals();await pg.close();}
 },120000);
 it("Dex batch cache independently validates fetched and canonical observed/received clocks, mint, pool, and tuple",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  const now=Date.now(), keys=["valid","future-fetched","future-observed","future-received","wrong-mint","wrong-pool","malformed","legacy","partial"].map(k=>"FixtureDex-"+k);
  const pair=(mint:string,mc=25000)=>({baseToken:{address:mint},quoteToken:{address:"SOL"},dexId:"pumpswap",pairAddress:"pool-"+mint,marketCap:mc,priceUsd:".001",liquidity:{usd:10000},volume:{h1:100}});
  const make=(mint:string)=>stampSnapshotReceipt(snapshotFromPairs(mint,[pair(mint)]),mint,"pool",now-3000);
  const vals:MarketSnapshot[]=keys.map(make);
  vals[2]={...vals[2],observedAt:new Date(now+10000).toISOString()};
  vals[3]={...vals[3],marketReceipt:{...vals[3].marketReceipt!,receivedAt:now+10000}};
  vals[4]=make("OtherMint");vals[5]={...vals[5],poolAddress:"otherpool"};
  vals[6]={...vals[6],marketReceipt:{...vals[6].marketReceipt!,fields:{...vals[6].marketReceipt!.fields,liq:NaN}}};
  vals[7]={...vals[7],marketReceipt:undefined};vals[8]={...vals[8],liqUsd:null};
  for(let i=0;i<keys.length;i++)await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"dex:"+keys[i]},${JSON.stringify(vals[i])}::jsonb,${new Date(i===1?now+10_000:now-2000)})`);
  const fetch=vi.fn(async(input:unknown)=>{
    const url=String(input);expect(url).toContain("tokens/v1/solana/");expect(url).not.toContain(keys[0]);
    return new Response(JSON.stringify(keys.slice(1).map(k=>pair(k,33000))));
  });vi.stubGlobal("fetch",fetch);
  try{
   const result=await getDexSnapshots(db,keys);
   expect(result.get(keys[0])?.mcapUsd).toBe(25000);
   for(const k of keys.slice(1))expect(result.get(k)?.mcapUsd).toBe(33000);
   expect(fetch).toHaveBeenCalledTimes(1);
   const cachedAgain=await getDexSnapshots(db,keys);
   expect(cachedAgain.size).toBe(keys.length);expect(fetch).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllGlobals();await pg.close();}
 },120000);
 it("Jupiter id-only response is unknown and never cached or clears migrated status",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  const mint="IdOnlyFixture";const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify([{id:mint,graduatedPool:null}])));
  vi.stubEnv("JUPITER_API_KEY","");vi.stubGlobal("fetch",fetch);
  try{
   const got=await jupiterRows(db,[mint],Date.now()+10000);expect(got.has(mint)).toBe(false);expect(fetch).toHaveBeenCalledTimes(1);
   expect((await pg.query("SELECT cache_key FROM market_cache WHERE cache_key='jupq:IdOnlyFixture'")).rows).toEqual([]);
   const snap={...emptySnapshot("dexscreener"),dexId:"pumpfun"};const ctx={gmgn:null,prevSource:null};
   expect(planFallback("curve_pair",snap,jupRowFrom({id:mint,graduatedPool:null}),ctx)).toMatchObject({migrated:null});
   expect(planFallback("curve_pair",snap,jupRowFrom({id:mint,usdPrice:.01}),ctx)).toMatchObject({migrated:null});
   expect(planFallback("curve_pair",snap,jupRowFrom({id:mint,usdPrice:.01,graduatedPool:null}),ctx)).toMatchObject({migrated:false});
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();await pg.close();}
 },120000);
 it("Jupiter price-only cache requires the exact response mint and actual clock, preserves known zero",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);vi.stubEnv("JUPITER_API_KEY","");
  const now=Date.now(),at=new Date(now-2000),keys=["jprice-valid","jprice-legacy","jprice-wrong","jprice-zero","jprice-future"];
  const good={priceUsd:1,liquidity:0,observedAt:at.toISOString()};
  const vals=[{...good,mint:keys[0]},good,{...good,mint:"other"},{...good,mint:keys[3],priceUsd:0},{...good,mint:keys[4],observedAt:new Date(now+30000).toISOString()}];
  for(let i=0;i<keys.length;i++)await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"jup:"+keys[i]},${JSON.stringify(vals[i])}::jsonb,${at})`);
  const fetch=vi.fn(async(input:unknown)=>{expect(String(input)).not.toContain(keys[0]);return new Response(JSON.stringify(Object.fromEntries(keys.slice(1).map(m=>[m,{usdPrice:2,liquidity:0}]))))});vi.stubGlobal("fetch",fetch);
  try{
   const out=await getJupiterPrices(db,keys);expect(out.get(keys[0])).toMatchObject({priceUsd:1,liquidity:0});
   for(const m of keys.slice(1))expect(out.get(m)).toMatchObject({priceUsd:2,liquidity:0});
   expect(fetch).toHaveBeenCalledTimes(1);expect((await getJupiterPrices(db,keys)).size).toBe(keys.length);expect(fetch).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();await pg.close();}
 },120000);
 it("future GMGN cannot become fallback/trigger divergence; valid current GMGN remains usable",()=>{
  const now=Date.now(),g={at:now+1000,mcap:300000,liq:20000,vol1h:1000,price:0.1,exchange:"pump_amm",buys1h:10,sells1h:5,change1h:3};
  const snap={...emptySnapshot("dexscreener"),pairCount:1,priceUsd:.01,mcapUsd:20000,liqUsd:10000,volH1:100,dexId:"pumpswap"};
  const ctx={gmgn:g,prevSource:null};
  expect(suspectReason(snap,ctx,now)).toBeNull();
  expect(planFallback("no_data",emptySnapshot(),null,ctx,now).kind).toBe("keep");
  expect(planFallback("no_data",emptySnapshot(),null,{...ctx,gmgn:{...g,at:now-1000}},now).kind).toBe("gmgn");
 });
});
