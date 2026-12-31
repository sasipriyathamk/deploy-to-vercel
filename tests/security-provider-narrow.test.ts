import { afterEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { getJupiterPrices } from "@/lib/market";
import { loadV01Feed, loadV01TokenDetail } from "@/lib/v01/data";
import { loadV1Feed, loadV1TokenDetail } from "@/lib/v1/data";
import { ensureV1TokenIntel } from "@/lib/v1/intel";
import { webhookAuthorized } from "@/lib/http";
const h=vi.hoisted(()=>({getDb:vi.fn(),ingest:vi.fn(),queue:vi.fn(),alerts:vi.fn(),after:vi.fn()}));
vi.mock("@/lib/db/index",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/db/index")>(),getDb:h.getDb}));
vi.mock("@/lib/pipeline",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/pipeline")>(),ingestHelius:h.ingest,processQueue:h.queue}));
vi.mock("@/lib/alerts/telegram",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/alerts/telegram")>(),flushAlerts:h.alerts}));
vi.mock("next/server",async(importOriginal)=>({...await importOriginal<typeof import("next/server")>(),after:h.after}));
import { POST as webhook } from "@/app/api/webhooks/helius/route";
import { GET as publicV01Detail } from "@/app/api/v01/tokens/[mint]/route";
import { GET as publicV1Detail } from "@/app/api/v1/tokens/[mint]/route";
const mint="So11111111111111111111111111111111111111112";
const other="11111111111111111111111111111111";
const dialect=new PgDialect();
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks();});
describe("narrow security and provider guards",()=>{
 it("denies missing, empty, incorrect and query-only webhook auth before body or DB work; accepts intended bearer",async()=>{
   for(const key of [undefined,"","   ","fixture-secret"]){
     vi.stubEnv("HELIUS_WEBHOOK_SECRET",key);
     for(const [suffix,headers] of [["",{}],["?secret=fixture-secret",{}],["",{authorization:"Bearer wrong"}]] as const){
       const req=new Request("https://fixture.invalid/api/webhooks/helius"+suffix,{method:"POST",headers,body:"[]"});
       expect(webhookAuthorized(req)).toBe(false);
       expect((await webhook(req)).status).toBe(401);
       expect(req.bodyUsed).toBe(false);
     }
   }
   expect(h.getDb).not.toHaveBeenCalled();expect(h.ingest).not.toHaveBeenCalled();expect(h.after).not.toHaveBeenCalled();
   h.getDb.mockResolvedValueOnce({});h.ingest.mockResolvedValueOnce({received:0,stored:0,queued:0});
   const good=new Request("https://fixture.invalid/api/webhooks/helius",{method:"POST",headers:{authorization:"Bearer fixture-secret"},body:"[]"});
   expect((await webhook(good)).status).toBe(200);expect(h.ingest).toHaveBeenCalledTimes(1);expect(h.after).toHaveBeenCalledTimes(1);
 });
 it("V0.1/V1 detail and feeds are stored-only even with missing holders/intel",async()=>{
   const pg=new PGlite();const local=drizzle(pg,{schema});
   try{
     await applyMigrations(local);
     await pg.exec(readFileSync("db/pipzo-v01.sql","utf8"));await pg.exec(readFileSync("db/pipzo-v01-pipeline.sql","utf8"));
     await pg.query("INSERT INTO public.tokens(mint,status,score,symbol,confidence,last_mcap_usd,price_at) VALUES ($1,'watching',70,'FIXTURE',70,20000,now())",[mint]);
     await pg.query("INSERT INTO pipzo.selected_wallets(address,label) VALUES ($1,'fixture')",[other]);
     await pg.query("INSERT INTO pipzo.tokens(mint,first_wallet,first_buy_at,first_buy_mcap_usd,last_mcap_usd,price_at) VALUES ($1,$2,now(),15000,20000,now())",[mint,other]);
     // The older V1 intel tables are absent from tracked DDL; emulate only their empty cache reads.
     // Every other read executes against real local migrations and seeded rows.
     const execute=vi.fn(async(q:SQL)=>{
       const statement=dialect.sqlToQuery(q).sql;
       expect(statement.trim()).toMatch(/^(SELECT|WITH)\b/i);
       if(/\bpipzo\.(token_intel_v1|dev_profiles_v1)\b/.test(statement))return {rows:[]};
       return await local.execute(q);
     });
     const db={execute} as unknown as AppDb;
     const fetch=vi.fn(()=>Promise.reject(new Error("unexpected outbound HTTP")));vi.stubGlobal("fetch",fetch);
     const v01=await loadV01TokenDetail(db,mint);
     expect(v01?.detail.item.mint).toBe(mint);expect(v01?.detail.holders).toBeNull();
     const forecastRead=()=>execute.mock.calls.some(([q])=>/WITH latest AS[\s\S]*token_score_history[\s\S]*obs_count/i.test(dialect.sqlToQuery(q).sql));
     expect(forecastRead()).toBe(true); // internal/default historical computation remains callable
     execute.mockClear();
     h.getDb.mockResolvedValue(db);
     const request=new Request("https://fixture.invalid/api/v01/tokens/"+mint),context={params:Promise.resolve({mint})};
     const p01=await publicV01Detail(request,context);expect(p01.status).toBe(200);expect(forecastRead()).toBe(false);
     const b01=await p01.json();expect(b01).not.toHaveProperty("forecast");expect(b01).not.toHaveProperty("v01Signals");
     execute.mockClear();
     const p1=await publicV1Detail(new Request("https://fixture.invalid/api/v1/tokens/"+mint),context);expect(p1.status).toBe(200);expect(forecastRead()).toBe(false);
     expect((await p1.json()).v01).toMatchObject({forecast:null,v01Signals:null,forecastStatus:"withheld_unverified_anchor"});
     const v1=await loadV1TokenDetail(db,mint);expect(v1).not.toBeNull();
     const feed01=await loadV01Feed(db);expect(feed01.items.some(x=>x.mint===mint)).toBe(true);
     const feed1=await loadV1Feed(db);expect(feed1.items.some(x=>x.mint===mint)).toBe(true);
     expect(fetch).not.toHaveBeenCalled();
   }finally{await pg.close();}
 },120000);
 it("keyed Jupiter price honors cap zero and does not dispatch HTTP",async()=>{
   const pg=new PGlite();const db=drizzle(pg,{schema});
   try{
     await applyMigrations(db);
     vi.stubEnv("JUPITER_API_KEY","fixture-key");
     vi.stubEnv("KEEL_KEYED_FALLBACK_DAILY_CAP","0");
     const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
     await expect(getJupiterPrices(db,[mint])).rejects.toThrow();
     expect(fetch).not.toHaveBeenCalled();
     expect((await pg.query("SELECT admitted FROM provider_daily_admissions WHERE provider='jupiter'")).rows).toEqual([]);
   }finally{await pg.close();}
 },120000);
 it("exact mint identity: decoy-only supplies no inferred token data; mixed response selects exact mint",async()=>{
   const pg=new PGlite();const local=drizzle(pg,{schema});
   try{
     await applyMigrations(local);
     vi.stubEnv("JUPITER_API_KEY","");vi.stubEnv("BIRDEYE_API_KEY","");
     // Cache write goes into mock-only fixtures because V1 schema is not in tracked migrations.
     const db={insert:local.insert.bind(local),execute:async(q:SQL)=>{
       const statement=dialect.sqlToQuery(q).sql;
       if(/\bpipzo\.(token_intel_v1|dev_profiles_v1)\b/.test(statement))return {rows:[]};
       return await local.execute(q);
     }} as unknown as AppDb;
     const decoy={id:other,firstPool:{createdAt:"2022-01-01T00:00:00Z"},audit:{devMints:999}};
     const exact={id:mint,firstPool:{createdAt:"2026-01-01T00:00:00Z"},audit:{devMints:2}};
     let payload=[decoy];
     vi.stubGlobal("fetch",vi.fn(async(input:RequestInfo|URL)=>{
       const url=String(input);
       if(url.includes("jup.ag/tokens/v2"))return new Response(JSON.stringify(payload));
       return new Response("{}",{status:404});
     }));
     const a=await ensureV1TokenIntel(db,mint,{forceRefresh:true});
     expect((await pg.query("SELECT status FROM provider_calls WHERE provider='jupiter_lite'")).rows).toEqual([{status:200}]);
     expect(a.trueAge.trueCreatedAt).toBeNull();expect(a.dev.totalLaunches).toBeNull();
     payload=[decoy,exact];
     const b=await ensureV1TokenIntel(db,mint,{forceRefresh:true});
     expect(b.trueAge.trueCreatedAt).toBe(Date.parse(exact.firstPool.createdAt));expect(b.dev.totalLaunches).toBe(2);
   }finally{await pg.close();}
 },120000);
});
