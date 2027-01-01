import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {loadFomoFeed,loadOutcomes,summarizeOutcomes,type OutcomeRow} from "@/lib/ui/phase3";

const now=Date.parse("2027-01-10T00:00Z");
const base:OutcomeRow={mint:"a",symbol:"A",locked_at:"2027-01-04T00:00Z",entry_confidence:85,entry_price_usd:1,entry_liq_usd:9000,hit_2x_at:"2027-01-05T00:00Z",last_updated_at:null,audit_flagged:false,audit_flag_codes:null};
describe("Phase3 rebased display receipts",()=>{
 it("removes flags and unknown audit state from both numerator and denominator",()=>{
  const summary=summarizeOutcomes([base,{...base,mint:"b",audit_flagged:true,audit_flag_codes:"ENTRY_LIQ_MISSING"},{...base,mint:"c",audit_flagged:null},{...base,mint:"d",hit_2x_at:null}]);
  expect(summary).toMatchObject({cohortN:4,n:2,observed:1,unknown:1,excludedAudit:1,excludedUnknown:1});
  expect(summarizeOutcomes([{...base,audit_flagged:true}])).toMatchObject({n:0,observed:0,ci:null,excludedAudit:1});
 });
 it("matches exact lock identity, multiple flags once, excludes downtime and young rows",async()=>{
  const client=new PGlite();try{
  await client.exec(`
  CREATE TABLE tokens(mint text primary key,name text,image_url text);
  INSERT INTO tokens VALUES ('a','Token A','https://cdn.example/a.png');
  CREATE TABLE conf80_locks(mint text primary key,symbol text,locked_at timestamptz,entry_confidence int,entry_price_usd float8,entry_liq_usd float8,hit_2x_at timestamptz,last_updated_at timestamptz);
  CREATE TABLE conf80_lock_audit_flags(mint text,locked_at timestamptz,flag_code text,evidence_version text);
  INSERT INTO conf80_locks VALUES
    ('a','A','2027-01-04',85,1,9000,'2027-01-05',null),
    ('b','B','2027-01-04',85,1,9000,'2027-01-05',null),
    ('gap','Gap','2026-12-30',85,1,9000,null,null),
    ('young','Young','2027-01-09',85,1,9000,null,null),
    ('old','Old','2026-11-01',85,1,9000,null,null);
  INSERT INTO conf80_lock_audit_flags VALUES
    ('a','2027-01-04','ENTRY_LIQ_MISSING','v1'),
    ('a','2027-01-04','ENTRY_LIQ_MISSING','v2'),
    ('a','2027-01-04','ADDITIONAL_TEST_FLAG','v1'),
    ('b','2027-01-03','ENTRY_LIQ_MISSING','v1');
  `);
  const rows=await loadOutcomes(drizzle(client,{schema}),now);
  expect(rows).toHaveLength(2);
  expect(rows.find(r=>r.mint==="a")).toMatchObject({audit_flagged:true,audit_flag_codes:"ADDITIONAL_TEST_FLAG, ENTRY_LIQ_MISSING",name:"Token A",image_url:"https://cdn.example/a.png"});
  expect(rows.find(r=>r.mint==="b")).toMatchObject({audit_flagged:false,audit_flag_codes:null});
  expect(summarizeOutcomes(rows)).toMatchObject({n:1,observed:1,excludedAudit:1,cohortN:2});
  }finally{await client.close()}
 });
 it("keeps P2 research-watch and legacy cache receipt counts separate, bounds pages and distinguishes unavailable",async()=>{
  const client=new PGlite();try{
  await client.exec(`
  CREATE TABLE tokens(mint text primary key,symbol text,status text,name text,image_url text);
  CREATE TABLE fomo_cache(mint text primary key,fetched_at timestamptz);
  CREATE TABLE keel_research_watch(mint text primary key,status text,enrolled_at timestamptz,last_attempt_at timestamptz,last_success_at timestamptz,thesis_count int,newest_thesis_at timestamptz);
  INSERT INTO tokens VALUES ('same','SAME','watching','Same token','https://cdn.example/same.png'),('old','OLD','seen',null,null),('future','FUT','seen',null,null);
  INSERT INTO fomo_cache VALUES ('thesis2:same','2027-01-09T22:00Z'),('old','2027-01-01T00:00Z'),('future','2027-01-11T00:00Z');
  INSERT INTO keel_research_watch VALUES
    ('same','error','2027-01-09T20:00Z','2027-01-09T23:00Z',null,null,null),
    ('old','ok','2027-01-08T00:00Z','2027-01-09T23:00Z','2027-01-09T23:00Z',5,'2027-01-09T20:00Z'),
    ('future','ok','2027-01-09T21:00Z','2027-01-11T00:00Z',null,null,null);
  INSERT INTO fomo_cache SELECT 'cache-'||n,'2027-01-09T01:00Z' FROM generate_series(1,25) n;
  `);
  const db=drizzle(client,{schema}),first=await loadFomoFeed(db,1,now);
  expect(first.cache?.rows).toHaveLength(24);expect(first.cache?.more).toBe(true);
  expect(first.research?.rows).toHaveLength(2);expect(first.research?.rows.find(r=>r.mint==="old")).toMatchObject({status:"ok",thesis_count:5});expect(first.research?.rows.find(r=>r.mint==="same")).toMatchObject({mint:"same",status:"error",thesis_count:null,last_success_at:null,name:"Same token",image_url:"https://cdn.example/same.png"});
  expect(first.cache?.rows.find(r=>r.mint==="same")).toMatchObject({symbol:"SAME",image_url:"https://cdn.example/same.png"});expect(first.more).toBe(true);
  expect(first).not.toHaveProperty("uniqueMints");
  const next=await loadFomoFeed(db,2,now);expect(next.cache?.rows).toHaveLength(2);expect(next.research?.rows).toHaveLength(0);expect(next.more).toBe(false);
  await client.exec("ALTER TABLE keel_research_watch RENAME TO fixture_unavailable_watch");
  const partial=await loadFomoFeed(db,1,now);expect(partial.research).toBeNull();expect(partial.cache?.rows).toHaveLength(24);
  }finally{await client.close()}
 });
});
