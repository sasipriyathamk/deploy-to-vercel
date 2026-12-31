import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {COVERAGE_CAP,coverageFreshness,coverageHours,evidenceOf,loadCoverage,summarizeCoverage,type EvidenceRow} from "@/lib/ui/coverage";
const now=Date.parse("2026-12-31T10:00Z");
const base:EvidenceRow={mint:"a",symbol:"A",status:"seen",first_seen_at:"2026-12-31T09:00Z",price_at:null,last_mcap_usd:null,last_liq_usd:null,sniper_hold:false,sniper_hold_at:null,sniper_promoted_at:null,first_t0_at:null,t0_passed:false,post_release_t0:false,job_status:null,job_run_after:null,ready_passing:null,ready_reason:null,ready_eval_at:null,ready_locked_at:null,locked_at:null,snapshot_status:null,snapshot_due_at:null,snapshot_completed_at:null,snapshot_missing:null,snapshot_errors:null,source:null,source_status:null,source_fetched_at:null};
describe("coverage receipts",()=>{
 it("marks cached coverage overdue only beyond two minutes and rejects unknown or future time",()=>{
  expect(coverageFreshness(now,now)).toBe("fresh");
  expect(coverageFreshness(now-120000,now)).toBe("fresh");
  expect(coverageFreshness(now-120001,now)).toBe("overdue");
  for(const bad of [null,undefined,"2026-12-31",NaN,Infinity,-1,0,now+1])expect(coverageFreshness(bad,now)).toBe("unknown");
  expect(coverageFreshness(now,NaN)).toBe("unknown");
 });
 it("bounds the cohort and never extrapolates empty or sample counts",()=>{
  expect(coverageHours("1")).toBe(1);expect(coverageHours("other")).toBe(24);
  expect(summarizeCoverage([],[],now,1)).toMatchObject({n:0,truncated:false,notRetained:0,oldestHold:null});
  const sample=Array.from({length:COVERAGE_CAP+1},(_,i)=>({...base,mint:String(i)}));
  const held=sample.map(r=>({mint:r.mint,symbol:null,sniper_hold_at:r.first_seen_at,sniper_hold_checked_at:null}));
  expect(summarizeCoverage(sample,held,now,24)).toMatchObject({n:COVERAGE_CAP,truncated:true,notRetained:COVERAGE_CAP,holds:COVERAGE_CAP,holdTruncated:true});
 });
 it("distinguishes missing and stale quote, and unknown source receipt",()=>{
  expect(evidenceOf(base,now)).toMatchObject({quote:"Missing quote",liquidity:"Missing / invalid",sourceState:"Unknown receipt"});
  expect(evidenceOf({...base,last_mcap_usd:12345,price_at:"2026-12-31T08:59Z",last_liq_usd:8499},now)).toMatchObject({quote:"Stale quote",liquidity:"Below floor"});
  expect(evidenceOf({...base,last_mcap_usd:12345,price_at:"2026-12-31T10:01Z",last_liq_usd:8500},now)).toMatchObject({quote:"Time unverified",liquidity:"At / above floor"});
 });
 it("never confuses a waiting receipt with a lock or a future event",()=>{
  expect(evidenceOf({...base,ready_passing:true,ready_reason:"holders_pending",ready_eval_at:"2026-12-31T09:30Z"},now)).toMatchObject({passing:true,locked:false,waitingReason:"Holder evidence pending"});
  expect(evidenceOf({...base,ready_passing:true,ready_eval_at:"2026-12-31T10:30Z",locked_at:"2026-12-31T10:30Z"},now)).toMatchObject({passing:false,locked:false});
 });
 it("keeps awaiting, held, T0 and released receipts separate",()=>{
  const rows=[{...base,mint:"queued",job_status:"pending",job_run_after:"2026-12-31T09:05Z"},{...base,mint:"held",sniper_hold:true},{...base,mint:"released",sniper_promoted_at:"2026-12-31T09:10Z",first_t0_at:"2026-12-31T09:15Z",t0_passed:false,post_release_t0:true}];
  expect(summarizeCoverage(rows,[],now,24)).toMatchObject({n:3,awaiting:1,queueDue:1,cohortHeld:1,cohortReleased:1,releasedAttempted:1,attempted:1,passed:0,notRetained:0});
 });
 it("classifies a due incomplete snapshot without exposing raw fields",()=>{
  expect(evidenceOf({...base,snapshot_status:"pending",snapshot_due_at:"2026-12-31T09:30Z"},now).captureState).toBe("Due, no completion recorded");
  expect(evidenceOf({...base,snapshot_status:"complete",snapshot_completed_at:"2026-12-31T09:30Z",snapshot_missing:1,source:"dex",source_status:"error",source_fetched_at:"2026-12-31T09:20Z"},now)).toMatchObject({captureState:"Incomplete recorded snapshot",sourceState:"Recorded error"});
 });
 it("executes bounded scalar receipt SQL against local Postgres fixture with no providers",async()=>{
  const client=new PGlite();
  try{
  await client.exec(`
CREATE TABLE tokens(mint text primary key,symbol text,status text,first_seen_at timestamptz,price_at timestamptz,last_mcap_usd double precision,last_liq_usd double precision,sniper_hold boolean,sniper_hold_at timestamptz,sniper_hold_checked_at timestamptz,sniper_promoted_at timestamptz);
CREATE TABLE conf80_locks(mint text primary key,locked_at timestamptz);
CREATE TABLE conf80_ready(mint text primary key,passing boolean,reason text,last_eval_at timestamptz,locked_at timestamptz);
CREATE TABLE token_checks(mint text,stage text,checked_at timestamptz,passed boolean);
CREATE TABLE pipeline_jobs(id bigint,type text,payload jsonb,status text,run_after timestamptz,created_at timestamptz);
CREATE TABLE capture_snapshots(id bigint,mint text,status text,due_at timestamptz,created_at timestamptz,completed_at timestamptz,missing int,errors int);
CREATE TABLE capture_sources(snapshot_id bigint,source text,status text,fetched_at timestamptz);
INSERT INTO tokens VALUES
('a','A','candidate','2026-12-31 09:15Z','2026-12-31 09:55Z',18000,9000,false,null,null,null),
('b','B','seen','2026-12-31 09:20Z',null,null,null,false,null,null,null),
('c','C','seen','2026-12-30 12:00Z',null,null,null,true,'2026-12-30 12:01Z',null,null),
('d','D','watching','2026-12-31 09:30Z','2026-12-31 09:50Z',20000,10000,false,'2026-12-31 09:31Z',null,'2026-12-31 09:35Z'),
('old','OLD','archived','2026-12-29 09:00Z',null,null,null,false,null,null,null);
INSERT INTO conf80_ready VALUES ('a',true,'holders_pending','2026-12-31 09:40Z',null);
INSERT INTO conf80_locks VALUES ('d','2026-12-31 09:55Z');
INSERT INTO token_checks VALUES ('a','t0','2026-12-31 09:22Z',true),('d','t0','2026-12-31 09:40Z',false),('d','t0','2026-12-31 10:30Z',true);
INSERT INTO pipeline_jobs VALUES (1,'enrich_t0','{"mint":"b"}','pending','2026-12-31 09:25Z','2026-12-31 09:21Z');
INSERT INTO capture_snapshots VALUES (1,'a','complete','2026-12-31 09:25Z','2026-12-31 09:25Z','2026-12-31 09:30Z',1,0);
INSERT INTO capture_sources VALUES (1,'dex','error','2026-12-31 09:25Z');
`);
  const db=drizzle(client,{schema});const result=await loadCoverage(db,24,now);
  expect(result).toMatchObject({n:4,attempted:2,passed:1,awaiting:1,queueDue:1,waiting:1,locked:1,cohortHeld:1,holds:1,cohortReleased:1,releasedAttempted:1,captureIncomplete:1,sourceErrors:1,liqMissing:2});
  expect((await loadCoverage(db,1,now))).toMatchObject({n:3,holds:1});
  }finally{await client.close()}
 });
});
