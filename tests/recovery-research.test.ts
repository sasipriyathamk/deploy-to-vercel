import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect,it } from "vitest";
import * as schema from "@/lib/db/schema";
import { readRecoveryStudy } from "@/lib/research/recoveries";
import { selectResearchCandidates } from "@/lib/research/collection";

it("prioritizes surfaced tokens, rotates active and historical locks, and cools failed requests",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
 await client.exec(`CREATE TABLE tokens(mint text PRIMARY KEY,symbol text,name text,image_url text,last_mcap_usd float8,price_at timestamptz);
 CREATE TABLE conf80_lock_ledger(mint text PRIMARY KEY,first_locked_at timestamptz,first_entry_mcap_usd float8);
 CREATE TABLE keel_entry_signals_v1(mint text,surfaced_at timestamptz,surfaced_mc float8);
 CREATE TABLE pro_suggested_alerts(mint text,entry_at timestamptz,entry_mcap float8);
 CREATE TABLE keel_research_watch(mint text PRIMARY KEY,enrolled_at timestamptz,last_attempt_at timestamptz,last_success_at timestamptz,thesis_count int,status text);
 INSERT INTO tokens(mint) VALUES ('old'),('new'),('failed'),('done'),('signal'),('pro');
 INSERT INTO keel_research_watch VALUES
 ('old',now()-interval '30 days',NULL,NULL,NULL,'queued'),
 ('failed',now()-interval '1 hour',now()-interval '10 minutes',NULL,NULL,'timeout'),
 ('done',now()-interval '1 hour',now()-interval '10 minutes',now()-interval '10 minutes',0,'ok');
 INSERT INTO conf80_lock_ledger VALUES ('old',now()-interval '30 days',20000),('new',now()-interval '40 minutes',20000),('failed',now()-interval '30 minutes',20000),('done',now()-interval '20 minutes',20000);
 INSERT INTO keel_entry_signals_v1 VALUES ('signal',now()-interval '5 minutes',20000);
 INSERT INTO pro_suggested_alerts VALUES ('pro',now()-interval '1 hour',20000);`);
 expect(await selectResearchCandidates(db,4)).toEqual([{mint:"signal"},{mint:"pro"},{mint:"new"},{mint:"old"}]);
 expect(await selectResearchCandidates(db,1,3)).toEqual([{mint:"old"}]);
 expect(await selectResearchCandidates(db,0)).toEqual([]);
 }finally{await client.close();}
},30000);

it("keeps original lock, excludes pre-lock, relock, duplicate and quarantined events, and distinguishes pending from missing",async()=>{
 const client=new PGlite(),db=drizzle(client,{schema});
 try{
 await client.exec(`CREATE TABLE tokens(mint text PRIMARY KEY,symbol text);
 CREATE TABLE conf80_locks(mint text PRIMARY KEY,locked_at timestamptz,entry_mcap_usd float8,relock boolean);
 CREATE TABLE token_lifecycle(mint text PRIMARY KEY,memory jsonb,stage text);
 CREATE TABLE keel_research_quotes(mint text,observed_at timestamptz,received_at timestamptz,mc float8);
 CREATE TABLE market_quote_quarantine(mint text,observed_at timestamptz);
 INSERT INTO tokens VALUES ('a','A'),('b','B'),('c','C');
 INSERT INTO conf80_locks VALUES ('a','2026-12-20 00:00Z',20000,false),('b','2026-12-20 00:00Z',20000,true),('c','2026-12-20 01:00Z',15000,false);
 INSERT INTO token_lifecycle VALUES ('a','{"milestones":[{"kind":"recovery","at":"2026-12-19T23:00:00Z","mcapUsd":14000},{"kind":"recovery","at":"2026-12-20T01:00:00Z","mcapUsd":16000},{"kind":"recovery","at":"2026-12-20T01:00:00Z","mcapUsd":16000},{"kind":"recovery","at":"2026-12-20T06:00:00Z","mcapUsd":21000}]}','dead'),
 ('b','{"milestones":[{"kind":"recovery","at":"2026-12-20T01:00:00Z","mcapUsd":16000}]}','active');
 INSERT INTO keel_research_quotes VALUES ('a','2026-12-20 01:15Z','2026-12-20 01:16Z',90000),('a','2026-12-20 01:17Z','2026-12-20 01:18Z',32000),('a','2026-12-20 02:01Z','2026-12-20 02:30Z',64000),('a','2026-12-20 07:00Z','2026-12-20 07:01Z',16000);
 INSERT INTO market_quote_quarantine VALUES ('a','2026-12-20 01:15Z');`);
 const result=await readRecoveryStudy(db,new Date("2026-12-20T08:00:00Z"));
 expect(result).toMatchObject({locks:2,lifecycleCount:1,recoveryTokens:1,totalEvents:2});
 const earliest=result.rows[1];
 expect(earliest).toMatchObject({entryMc:20000,mc:16000,ordinal:1,stage:"dead"});
 expect(earliest.checkpoints.map(p=>[p.status,p.multiple])).toEqual([["observed",2],["missing",null],["observed",1],["pending",null]]);
 expect(result.rows[0].ordinal).toBe(2);
 }finally{await client.close();}
},30000);
