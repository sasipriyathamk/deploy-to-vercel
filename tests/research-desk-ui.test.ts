import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {describeResearchObservation,loadResearchDesk,loadResearchToken,researchFilters,selectResearch,researchPagination,RESEARCH_COHORT_CAP,RESEARCH_CHECK_CAP,type ResearchItem} from "@/lib/ui/research-desk";
import type {RawCheck} from "@/lib/ui/smart-observations";
const now=Date.parse("2026-12-31T15:00Z"),t=(m:number)=>new Date(now-m*60000).toISOString(),pool="3".repeat(32);
const anchors={seenAt:now-60*60000,lockAt:null,lockMc:null};
const check=(m:number,mc:number,over:Partial<RawCheck>={}):RawCheck=>({id:m,stage:"t0",checked_at:t(m-0.25),passed:true,observed_at:t(m),price_at:t(m),price_clock_present:true,source:"dexscreener",cap_origin:"dexscreener.marketCap",pool,dex:"raydium",price:mc/1e9,mc,liq:9000,vol60:5000,migrated:null,...over});
const life=(stage:string|null,mc:unknown,over:Record<string,unknown>={})=>({stage,updatedAt:t(0.5),currentMc:mc,waves:1,recoveries:0,endedAt:null,recoveryAt:null,deadAt:null,...over});
const obs=(checks:RawCheck[],l=life(null,null),q:{observed_at:unknown}[]=[])=>
 describeResearchObservation(checks,q,l,anchors,now);
const item=(mint:string,confidence:number|null,observation:ReturnType<typeof obs>,seen=now):ResearchItem=>({mint,symbol:mint,name:null,image:null,firstSeenAt:seen,status:"seen",confidence,held:false,released:false,source:null,lockedAt:null,lockConfidence:null,lockMc:null,observation});
describe("research desk factual observations",()=>{
 it("clamps manually requested out-of-range pages, even when no records match",()=>{
  expect(researchPagination(6,99)).toEqual({page:1,pages:1,start:0,end:20});
  expect(researchPagination(25,99)).toEqual({page:2,pages:2,start:20,end:40});
  expect(researchPagination(0,99)).toEqual({page:1,pages:1,start:0,end:20});
  expect(researchPagination(25,NaN).page).toBe(1);
 });
 it("separates fresh direct comparisons from missing/stale/future/quarantined/FDV evidence",()=>{
  const expansion=obs([check(2,24000),check(20,20000)]);
  expect(expansion).toMatchObject({label:"Expansion observed",evidence:"recent",sampledPeak:24000,comparisonCount:2});
  expect(expansion.move).toBeCloseTo(20);
  const stale=obs([check(90,24000),check(100,20000)],life("dead",24000,{endedAt:t(100),deadAt:t(100)}));expect(stale).toMatchObject({label:"Unverified",evidence:"stale",move:null});
  expect(obs([check(2,24000,{cap_origin:"fdv"})])).toMatchObject({label:"Unverified",evidence:"unverified"});
  expect(obs([check(2,24000)],life(null,null),[{observed_at:t(2)}])).toMatchObject({label:"Unverified",evidence:"unverified"});
  expect(obs([check(-1,24000)])).toMatchObject({label:"Unverified",evidence:"unverified"});
  const crossPool=obs([check(2,24000),check(20,20000,{pool:"4".repeat(32)})]);expect(crossPool).toMatchObject({label:"Unverified",evidence:"recent",move:null,sampledPeak:null});
  const disagreement=obs([check(2,24000),check(2,22000,{id:99})]);expect(disagreement.label).toBe("Unverified");
  const cooling=obs([check(2,19000),check(20,25000)]);expect(cooling.label).toBe("Cooling");expect(cooling.sampledDrawdown).toBeCloseTo(24);
 });
 it("uses dated matched lifecycle facts only; adverse records are not inferred from missing values",()=>{
  const q=[check(2,20000)];
  expect(obs(q,life("watching",20000)).label).toBe("Building");
  expect(obs(q,life("active",20000)).label).toBe("Holding");
  expect(obs(q,life("active",21000)).label).toBe("Unverified");
  expect(obs(q,life("active",20000,{updatedAt:t(1.9)})).label).toBe("Unverified"); // before receipt ingestion
  expect(obs(q,life("active",20000,{updatedAt:t(90)})).label).toBe("Unverified");
  expect(obs([check(2,24000),check(20,20000)],life("cooling",24000)).label).toBe("Reclaim watch");
  expect(obs(q,life("survived_dip",20000,{recoveries:1,recoveryAt:t(10),waves:2})).label).toBe("Reclaim observed");
  expect(obs(q,life("survived_dip",20000,{recoveries:1,recoveryAt:t(-1)})).label).toBe("Unverified");
  const dead=life("dead",20000,{endedAt:t(10),deadAt:t(10)});
  expect(obs(q,dead).label).toBe("Failed");
  expect(obs(q,life("dead",20000)).label).toBe("Unverified");
  expect(describeResearchObservation(q,[],dead,{...anchors,lockAt:now-5*60000},now).label).toBe("Unverified");
  expect(obs(q,life("dead",20000,{endedAt:t(10),deadAt:t(10),recoveryAt:t(5)})).label).toBe("Unverified");
 });
 it("filters only its bounded in-memory population, unknown never included in numeric ranges and sorted last",()=>{
  const u=item("U",null,obs([])),exp=item("EXP",85,obs([check(2,30000),check(20,20000)])),old=item("OLD",90,obs([check(90,200000)])),down=item("DOWN",82,obs([check(2,15000,{liq:3000}),check(20,25000)]));
  const all=[u,exp,old,down];
  expect(selectResearch(all,researchFilters({cap:"medium",sort:"cap"})).map(x=>x.mint)).toEqual(["EXP"]);
  expect(selectResearch(all,researchFilters({cap:"unknown"})).map(x=>x.mint)).toEqual(["OLD","U"]);
  expect(selectResearch(all,researchFilters({liquidity:"below",drawdown:"high"})).map(x=>x.mint)).toEqual(["DOWN"]);
  expect(selectResearch(all,researchFilters({move:"up",peak:"25",confidence:"85"})).map(x=>x.mint)).toEqual(["EXP"]);
  expect(selectResearch(all,researchFilters({sort:"move"})).map(x=>x.mint)).toEqual(["EXP","DOWN","OLD","U"]);
  expect(selectResearch(all,researchFilters({label:"Unverified",q:"old"})).map(x=>x.mint)).toEqual(["OLD"]);
  expect(researchFilters({confidence:"88",sort:"unknown",label:"BUY"})).toMatchObject({confidence:"any",sort:"newest",label:"any"});
 });
 it("executes bounded scalar descriptor SQL in local PGlite with cap sentinel, held/low cap and no provider calls",async()=>{
  const c=new PGlite();
  try{
   await c.exec(`CREATE TABLE tokens(mint text primary key,symbol text,name text,image_url text,first_seen_at timestamptz,status text,confidence int,sniper_hold boolean,sniper_promoted_at timestamptz,discovery_source text);
   CREATE TABLE conf80_locks(mint text primary key,locked_at timestamptz,entry_confidence int,entry_mcap_usd float8);
   CREATE TABLE token_lifecycle(mint text primary key,stage text,updated_at timestamptz,memory jsonb,wave_count int,dip_recoveries int,ended_at timestamptz);
   CREATE TABLE token_checks(id bigint primary key,mint text,stage text,checked_at timestamptz,passed boolean,payload jsonb);
   CREATE TABLE market_quote_quarantine(mint text,observed_at timestamptz,source text);
   CREATE INDEX checks_mint_clock ON token_checks(mint,checked_at DESC);
   CREATE INDEX tokens_clock ON tokens(first_seen_at DESC,mint);
   INSERT INTO tokens SELECT 'mint'||i,'T'||i,null,null,'2026-12-31 14:00Z'::timestamptz-i*interval '1 minute','seen',70,i=1,null,'fixture' FROM generate_series(1,151) i;
   INSERT INTO tokens VALUES('future','F',null,null,'2027-01-01 00:00Z','seen',90,false,null,null),('old','O',null,null,'2026-12-01 00:00Z','seen',90,false,null,null);
   INSERT INTO token_lifecycle VALUES('mint1','watching','2026-12-31 14:59:30Z','{"currentMcap":3000,"milestones":[]}',0,0,null);
   `);
   for(let i=0;i<17;i++){const q=check(i===0?2:20+i,i===0?3000:2900);
    await c.query("INSERT INTO token_checks VALUES($1,'mint1','t0',$2,true,$3::jsonb)",[i,q.checked_at,JSON.stringify({snap:{source:q.source,capOrigin:q.cap_origin,poolAddress:q.pool,dexId:q.dex,observedAt:q.observed_at,priceObservedAt:q.price_at,priceUsd:q.price,mcapUsd:q.mc,liqUsd:q.liq,volH1:q.vol60}})]);
   }
   const db=drizzle(c,{schema});
   const desk=await loadResearchDesk(db,now);
   expect(desk.items).toHaveLength(RESEARCH_COHORT_CAP);expect(desk.capped).toBe(true);
   expect(desk.items[0]).toMatchObject({mint:"mint1",held:true,observation:{label:"Building",evidence:"recent",checkCount:RESEARCH_CHECK_CAP,checkCapped:true}});
   expect(desk.items[0]?.observation.quote?.mc).toBe(3000); // research, not a Live eligibility change
   expect(desk.items.some(x=>x.mint==="mint151"||x.mint==="future"||x.mint==="old")).toBe(false);
   expect((await loadResearchToken(db,"mint1",now))?.observation.label).toBe("Building");
   expect(await loadResearchToken(db,"none",now)).toBeNull();
   await c.exec("INSERT INTO market_quote_quarantine VALUES('mint1','2026-12-31 14:58Z','dexscreener')");
   expect((await loadResearchToken(db,"mint1",now))?.observation.label).toBe("Unverified");
  }finally{await c.close()}
 });
});
