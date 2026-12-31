import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {inspectQuote,summarizeObservations,loadSmartObservations,type RawCheck} from "@/lib/ui/smart-observations";
const now=Date.parse("2026-12-31T10:00Z"),pool="2".repeat(32);
const base:RawCheck={id:1,stage:"t15",checked_at:"2026-12-31T09:57Z",passed:true,observed_at:"2026-12-31T09:55Z",price_at:null,price_clock_present:false,source:"dexscreener",cap_origin:"dexscreener.marketCap",pool,dex:"raydium",price:0.001,mc:10000,liq:9000,vol60:4000,migrated:"false"};
const prior:RawCheck={...base,id:2,checked_at:"2026-12-31T09:40Z",observed_at:"2026-12-31T09:39Z",price:0.002,mc:20000,liq:10000,vol60:5000};
const anchors={seenAt:Date.parse("2026-12-31T08:00Z"),lockAt:Date.parse("2026-12-31T09:30Z"),lockMc:12000};
describe("token factual observations",()=>{
 it("compares matching fresh pair observations and calculates sampled peak/drawdown",()=>{
  const x=summarizeObservations([base,prior],[],[],null,anchors,now);
  expect(x.comparison).toMatchObject({mcChange:-50,drawdown:-50,count:2});expect(x.comparison?.liqChange).toBeCloseTo(-10);expect(x.comparison?.volChange).toBeCloseTo(-20);
  expect(x.events.map(e=>e.at)).toEqual([...x.events.map(e=>e.at)].sort((a,b)=>a-b));
 });
 it("rejects FDV, fallback-mixed, missing/future clocks, mismatched clock, unknown pool, and quarantined quotes",()=>{
  for(const r of [{...base,cap_origin:"dexscreener.fdv"},{...base,source:"jupiter",cap_origin:"jupiter.marketCap"},{...base,source:"dex+jupiter"},{...base,observed_at:null},{...base,observed_at:"2026-12-31T10:10Z"},{...base,price_clock_present:true,price_at:null},{...base,price_clock_present:true,price_at:"2026-12-31T09:50Z"},{...base,pool:null}])expect(inspectQuote(r,now,new Set())).toBeNull();
  expect(inspectQuote(base,now,new Set([Date.parse("2026-12-31T09:55Z")]))).toBeNull();
 });
 it("withholds stale or no previous comparable quote, not fabricate zero liquidity",()=>{
  const a={...base,checked_at:"2026-12-31T09:40Z",observed_at:"2026-12-31T09:35Z",liq:null,vol60:null};
  const x=summarizeObservations([a,prior],[],[],null,anchors,now);
  expect(x.comparison).toBeNull();expect(x.issue).toMatch(/older than 15/);
  const y=summarizeObservations([{...base,liq:null,vol60:null},prior],[],[],null,anchors,now);
  expect(y.comparison).toMatchObject({liqChange:null,volChange:null});
  expect(summarizeObservations([base,{...prior,pool:"3".repeat(32)}],[],[],null,anchors,now).comparison).toBeNull();
 });
 it("withholds conflicting duplicate and does not turn repeated cached observation into movement",()=>{
  const conflict={...base,id:3,mc:11000};
  expect(summarizeObservations([base,conflict,prior],[],[],null,anchors,now)).toMatchObject({comparison:null,latest:null,issue:"Same-time receipts disagree; current comparison withheld."});
  expect(summarizeObservations([base,{...base,id:4}],[],[],null,anchors,now).comparison).toBeNull();
  expect(summarizeObservations([base,prior],[{observed_at:base.observed_at}],[],null,anchors,now).comparison).toBeNull();
 });
 it("keeps observed vs received chronology, ignores future claims and makes migration evidence descriptive",()=>{
  const x=summarizeObservations([{...base,migrated:"true"},prior],[],[{published_at:"2026-12-31T08:30Z",received_at:"2026-12-31T09:50Z"},{published_at:"2026-12-31T09:55Z",received_at:"2026-12-31T09:50Z"}],null,anchors,now);
  expect(x.recordedMigration).toBe(true);expect(x.thesisReceipts).toBe(1);
  expect(x.events.find(e=>e.label==="FOMO thesis claim")).toMatchObject({at:Date.parse("2026-12-31T08:30Z"),received:Date.parse("2026-12-31T09:50Z")});
  expect(x.walletCounts).toBeNull();expect(summarizeObservations([],[],null,null,{seenAt:null,lockAt:null,lockMc:null},now)).toMatchObject({comparison:null,thesesUnavailable:true,checkCount:0});
 });
 it("uses real bounded SQL with scalar stored receipts in PGlite fixture",async()=>{
  const client=new PGlite();
  try{
   await client.exec(`CREATE TABLE token_checks(id bigint,mint text,stage text,checked_at timestamptz,passed boolean,payload jsonb);
   CREATE TABLE market_quote_quarantine(mint text,observed_at timestamptz,source text);
   CREATE TABLE keel_research_theses(mint text,thesis_id text,published_at timestamptz,received_at timestamptz);
   CREATE TABLE wallets(address text);
   CREATE TABLE raw_events(signature text,wallet text,mint text,side text,block_time timestamptz,ingested_at timestamptz,err boolean,research_parsed_at timestamptz);
   INSERT INTO wallets VALUES ('w'),('v');
   INSERT INTO raw_events VALUES ('1','w','m','buy','2026-12-31 09:15Z','2026-12-31 09:16Z',false,NULL),('2','v','m','sell','2026-12-31 08:30Z','2026-12-31 08:35Z',false,'2026-12-31 08:36Z'),('3','untracked','m','buy','2026-12-31 09:40Z','2026-12-31 09:41Z',false,NULL),('4','v','m','sell','2026-12-31 09:35Z','2026-12-31 09:36Z',false,NULL),('5','v','m','buy','2026-12-31 09:40Z','2026-12-31 09:30Z',false,NULL),('6','v','m','buy','2026-12-31 09:40Z','2026-12-31 09:41Z',false,'2026-12-31 10:01Z');
   INSERT INTO keel_research_theses VALUES ('m','a','2026-12-31 09:00Z','2026-12-31 09:45Z');
   `);
   const snap=(r:RawCheck)=>JSON.stringify({source:r.source,observedAt:r.observed_at,capOrigin:r.cap_origin,poolAddress:r.pool,dexId:r.dex,priceUsd:r.price,mcapUsd:r.mc,liqUsd:r.liq,volH1:r.vol60,migrated:false});
   await client.query("INSERT INTO token_checks VALUES (1,'m','t15',$1,true,$2::jsonb),(2,'m','t0',$3,true,$4::jsonb)",[base.checked_at,JSON.stringify({snap:JSON.parse(snap(base))}),prior.checked_at,snap(prior)]);
   const output=await loadSmartObservations(drizzle(client,{schema}),"m",anchors,now);
   expect(output).toMatchObject({checkCount:2,thesisReceipts:1,walletCounts:{n:3,buys:1,sells:1,wallets:2,buyers:1,previousBuyers:0,previousSells:1,previousWallets:1,parseClockUnknown:2},comparison:{mcChange:-50,drawdown:-50}});
  }finally{await client.close()}
 });
});
