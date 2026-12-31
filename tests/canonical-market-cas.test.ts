// Deterministic offline database interleavings, not a physical two-session concurrency test.
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {sql} from "drizzle-orm";
import {afterAll,afterEach,beforeAll,describe,expect,it,vi} from "vitest";
import * as schema from "@/lib/db/schema";
import {applyMigrations} from "@/lib/db/migrate";
import {getToken,updateToken,persistMarketCheck,enqueueJob,type TokenPatch} from "@/lib/db/repo";
import {canonicalMarketClockFence} from "@/lib/db/market-cas";
import {marketReceipt,stampSnapshotReceipt} from "@/lib/logic/market-receipt.mjs";
import * as market from "@/lib/market";
import {processQueue} from "@/lib/pipeline";
import {runLiveStep} from "@/lib/live/step";
const pg=new PGlite(),db=drizzle(pg,{schema});
beforeAll(async()=>{await applyMigrations(db)},120000);afterAll(async()=>{await pg.close()});afterEach(()=>vi.restoreAllMocks());
const capture=(mint:string,clock:number,mc:number|null,price:number|null):TokenPatch=>({
 marketReceipt:marketReceipt({mint,baseMint:mint,pool:"fixture-pool",source:"dexscreener",observedAt:clock,receivedAt:clock,capOrigin:"dexscreener.marketCap",mc,price,liq:9000}),
 mcapAt:mc==null?null:new Date(clock),lastMcapUsd:mc,lastLiqUsd:9000,...(price==null?{}:{lastPriceUsd:price,priceAt:new Date(clock)}),
});
const seed=async(mint:string,status="watching")=>db.execute(sql`INSERT INTO tokens(mint,status,score,confidence,first_seen_at,entry_at,entry_price_usd,entry_mcap_usd,ath_price_usd,ath_mcap_usd) VALUES(${mint},${status},80,80,now()-interval '2 hours',now()-interval '1 hour',.001,10000,.001,10000)`);
const expected=(t:NonNullable<Awaited<ReturnType<typeof getToken>>>,at:number)=>({priceAt:t.priceAt??null,lastCheckedAt:t.lastCheckedAt,observedAt:new Date(at),rowRevision:t.rowRevision});
describe("atomic canonical market writers",()=>{
 it("competing read snapshots: older/equal-conflict/null never lose newer MC-only state or write Pro/evidence/anchor",async()=>{
  const mint="cas-one",at=Date.now()-2000;await seed(mint);const old1=(await getToken(db,mint))!,old2=(await getToken(db,mint))!;
  expect(old1.rowRevision).toBeTruthy();expect(old2.rowRevision).toBe(old1.rowRevision);expect(JSON.stringify(old1)).not.toContain("rowRevision");expect(Object.keys(old1)).not.toContain("rowRevision");
  expect(await updateToken(db,mint,{...capture(mint,at,30000,null),confidence:83,gainPct:12,athMcapUsd:30000},old1)).toBe(true);
  const oldPatch={...capture(mint,at-1000,20000,.002),confidence:99,gainPct:900,athMcapUsd:999000,entryAt:new Date(at)};
  expect(await updateToken(db,mint,oldPatch,old2)).toBe(false);
  const row={mint,stage:"gain_refresh",passed:true,flags:{},payload:{}};
  expect(await persistMarketCheck(db,mint,oldPatch,row,expected(old2,at-1000))).toBe(false);
  const cur=(await getToken(db,mint))!;expect(cur.marketReceipt?.observedAt).toBe(at);expect(cur.mcapAt?.getTime()).toBe(at);expect(cur.confidence).toBe(83);expect(cur.athMcapUsd).toBe(30000);expect(cur.entryAt?.getTime()).toBe(old1.entryAt?.getTime());
  expect(await updateToken(db,mint,oldPatch,cur)).toBe(false);
  expect(await updateToken(db,mint,capture(mint,at,31000,null),cur)).toBe(false);
  expect(await updateToken(db,mint,{marketReceipt:null,mcapAt:null,lastMcapUsd:1,confidence:99},cur)).toBe(false);
  expect(await updateToken(db,mint,{...capture(mint,at+1000,31000,.0031),lastMcapUsd:1},cur)).toBe(false);
  expect(await updateToken(db,mint,{...capture(mint,at+1000,31000,.0031),confidence:84},cur)).toBe(true);
  expect((await pg.query("SELECT mint FROM token_checks WHERE mint=$1",[mint])).rows).toEqual([]);
  expect((await pg.query("SELECT mint FROM pro_confidence_readings WHERE mint=$1",[mint])).rows).toEqual([]);
  expect((await getToken(db,mint))?.marketReceipt?.observedAt).toBe(at+1000);
 });
 it("row CAS catches unrelated gain/anchor revision even if quote and job clocks match",async()=>{
  const mint="cas-metadata",at=Date.now()-2000;await seed(mint);const old=(await getToken(db,mint))!;
  await db.execute(sql`UPDATE tokens SET ath_price_usd=.005,gain_pct=25 WHERE mint=${mint}`);
  expect(await updateToken(db,mint,{...capture(mint,at,22000,.0022),athPriceUsd:.0022,gainPct:1},old)).toBe(false);expect((await getToken(db,mint))?.athPriceUsd).toBe(.005);
 });
 it("queue conflict defers existing job, no stale successful check/follow-up/Pro entry, no immediate provider fetch",async()=>{
  const mint="cas-queue",at=Date.now()-2000;await seed(mint,"candidate");
  const earlier=stampSnapshotReceipt({...market.emptySnapshot("dexscreener"),baseMint:mint,poolAddress:"fixture-pool",capOrigin:"dexscreener.marketCap",priceUsd:.002,mcapUsd:20000,liqUsd:20000,volH1:30000,volM5:2000,buysM5:40,sellsM5:5,pairCount:1},mint,"pool",at-1000);
  const fetch=vi.spyOn(market,"loadMarket").mockImplementation(async()=>{const fresh=(await getToken(db,mint))!;expect(await updateToken(db,mint,{...capture(mint,at,30000,null),confidence:81},fresh)).toBe(true);return earlier});vi.spyOn(market,"loadRug").mockResolvedValue(null);
  await enqueueJob(db,"recheck_t15",{mint},new Date(Date.now()-1000));
  const result=await processQueue(db,1,10000,{maintenance:false,flush:false});expect(result).toMatchObject({released:1,done:0,failed:0});expect(fetch).toHaveBeenCalledTimes(1);
  const cur=(await getToken(db,mint))!;expect(cur.status).toBe("candidate");expect(cur.confidence).toBe(81);expect(cur.marketReceipt?.observedAt).toBe(at);
  expect((await pg.query("SELECT stage FROM token_checks WHERE mint=$1",[mint])).rows).toEqual([]);expect((await pg.query("SELECT type,status FROM pipeline_jobs WHERE payload->>'mint'=$1",[mint])).rows).toEqual([{type:"recheck_t15",status:"pending"}]);
 });
 it("permanently unavailable canonical data is recorded and bounded, without new score or false evidence",async()=>{
  const mint="cas-unavailable",at=Date.now()-2000;
  await seed(mint,"candidate");
  const old=(await getToken(db,mint))!;
  expect(await updateToken(db,mint,{...capture(mint,at,30000,null),confidence:83,gainPct:10},old)).toBe(true);
  const fetch=vi.spyOn(market,"loadMarket").mockResolvedValue(market.emptySnapshot("unavailable"));
  await enqueueJob(db,"recheck_trade",{mint},new Date(Date.now()-1000));
  const first=await processQueue(db,1,10000,{maintenance:false,flush:false});
  expect(first).toMatchObject({released:0,done:0,failed:1});
  const jobs=await pg.query<{status:string;attempts:number;last_error:string;delay:number}>("SELECT status,attempts,last_error, EXTRACT(epoch FROM (run_after-now()))::int delay FROM pipeline_jobs WHERE payload->>'mint'=$1",[mint]);
  expect(jobs.rows).toMatchObject([{status:"pending",attempts:1,last_error:"unverified current market receipt"}]);
  expect(jobs.rows[0]!.delay).toBeGreaterThanOrEqual(230);
  await db.execute(sql`UPDATE pipeline_jobs SET attempts=7,run_after=now()-interval '1 second' WHERE payload->>'mint'=${mint}`);
  const terminal=await processQueue(db,1,10000,{maintenance:false,flush:false});
  expect(terminal).toMatchObject({released:0,done:0,failed:1});
  expect((await pg.query("SELECT status,attempts,last_error FROM pipeline_jobs WHERE payload->>'mint'=$1",[mint])).rows).toEqual([{status:"failed",attempts:8,last_error:"unverified current market receipt"}]);
  expect(fetch).toHaveBeenCalledTimes(2);
  const curr=(await getToken(db,mint))!;
  expect(curr).toMatchObject({status:"candidate",confidence:83,gainPct:10,lastMcapUsd:30000});
  expect(curr.marketReceipt?.observedAt).toBe(at);
  const checks=(await pg.query<{stage:string;passed:boolean;payload:{snap:{priceUsd:null;mcapUsd:null}}}>("SELECT stage,passed,payload FROM token_checks WHERE mint=$1",[mint])).rows;
  expect(checks).toHaveLength(2);
  expect(checks.every(c=>c.stage==="market_evidence_unavailable"&&c.passed===false&&c.payload.snap.priceUsd==null&&c.payload.snap.mcapUsd==null)).toBe(true);
 });
 it("live batch loses to newer MC-only state in existing read/fetch gap and does not advertise stale row saved",async()=>{
  const mint="cas-live",at=Date.now()-1000;await seed(mint);
  const before=(await getToken(db,mint))!;expect(await updateToken(db,mint,capture(mint,at-5000,11000,.0011),before)).toBe(true);
  const snap=stampSnapshotReceipt({...market.emptySnapshot("dexscreener"),baseMint:mint,poolAddress:"fixture-pool",capOrigin:"dexscreener.marketCap",priceUsd:.002,mcapUsd:20000,liqUsd:9000,pairCount:1,volH1:1000},mint,"pool",at-500);
  vi.spyOn(market,"getDexSnapshots").mockImplementation(async()=>{const fresh=(await getToken(db,mint))!;await updateToken(db,mint,{...capture(mint,at,30000,null),athMcapUsd:30000,gainPct:200},fresh);return new Map([[mint,snap]])});
  const result=await runLiveStep(db,{mints:[mint],priceOnly:true,deadline:Date.now()+15000});expect(result.priced).toBe(0);expect((await getToken(db,mint))?.marketReceipt?.observedAt).toBe(at);expect((await getToken(db,mint))?.athMcapUsd).toBe(30000);
 });
 it("scalar batch fence rejects older and equal conflicting clocks without depending on price_at",async()=>{
  const mint="cas-scalar",at=Date.now()-2000;await seed(mint);const t=(await getToken(db,mint))!;await updateToken(db,mint,capture(mint,at,35000,null),t);
  const candidate=capture(mint,at-1000,20000,.002);
  const fence=canonicalMarketClockFence({receipt:sql`t.market_receipt`,priceAt:sql`t.price_at`,mcapAt:sql`t.mcap_at`,incomingReceipt:sql`${JSON.stringify(candidate.marketReceipt)}::jsonb`,incomingAt:sql`${new Date(at-1000)}::timestamptz`});
  const rows=await db.execute(sql`UPDATE tokens t SET last_mcap_usd=20000 WHERE t.mint=${mint} AND ${fence} RETURNING mint`);expect(rows.rows).toEqual([]);expect((await getToken(db,mint))?.lastMcapUsd).toBe(35000);
 });
});
