import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { cacheGet, emptySnapshot } from "@/lib/market";
import { jupiterRows, planFallback, suspectReason } from "@/lib/market-fallback";
import { readCache } from "@/lib/db/repo";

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
 it("future GMGN cannot become fallback/trigger divergence; valid current GMGN remains usable",()=>{
  const now=Date.now(),g={at:now+1000,mcap:300000,liq:20000,vol1h:1000,price:0.1,exchange:"pump_amm",buys1h:10,sells1h:5,change1h:3};
  const snap={...emptySnapshot("dexscreener"),pairCount:1,priceUsd:.01,mcapUsd:20000,liqUsd:10000,volH1:100,dexId:"pumpswap"};
  const ctx={gmgn:g,prevSource:null};
  expect(suspectReason(snap,ctx,now)).toBeNull();
  expect(planFallback("no_data",emptySnapshot(),null,ctx,now).kind).toBe("keep");
  expect(planFallback("no_data",emptySnapshot(),null,{...ctx,gmgn:{...g,at:now-1000}},now).kind).toBe("gmgn");
 });
});
