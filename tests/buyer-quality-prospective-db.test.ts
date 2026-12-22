import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it, expect } from "vitest";
import type { AppDb } from "../src/lib/db";
import { enrollProspective, captureAtLock, readProspective } from "../src/lib/buyer-quality/prospective-worker";
import { journal } from "../src/lib/buyer-quality/worker";
it("freezes only new first locks, rejects late entry evidence and preserves legacy rows",async()=>{
 const pg=new PGlite();
 try{
 await pg.exec(`
 CREATE TABLE bq_cohorts(revision text PRIMARY KEY,started_at timestamptz DEFAULT clock_timestamp());
 CREATE TABLE bq_frozen(revision text,mint text,snapshot jsonb,recorded_at timestamptz DEFAULT clock_timestamp(),PRIMARY KEY(revision,mint));
 CREATE TABLE conf80_lock_ledger(mint text PRIMARY KEY,first_locked_at timestamptz,first_entry_mcap_usd float8,first_confidence int);
 CREATE TABLE tokens(mint text PRIMARY KEY,symbol text,gmgn jsonb,gmgn_at timestamptz);
 CREATE TABLE gmgn_state(k text PRIMARY KEY,v text,updated_at timestamptz DEFAULT now());
 CREATE TABLE bq_receipts(event_id bigint PRIMARY KEY,mint text,evidence jsonb,received_at timestamptz DEFAULT clock_timestamp());
 CREATE TABLE bq_research_receipts(event_id bigint PRIMARY KEY,mint text,source text,observed_at timestamptz,received_at timestamptz DEFAULT clock_timestamp(),evidence jsonb);
 CREATE TABLE token_score_history(id bigint PRIMARY KEY,mint text,source text,observed_at timestamptz,momentum int,holder_count int,smart_degen_count int,buy_pressure float8,bundler_rate float8,top10_rate float8,metrics jsonb);
 INSERT INTO bq_cohorts VALUES ('bq-rolling-v2',now()-interval '2 days'),('bq-prospective-v4',now()-interval '1 hour'),('bq-lock-fallback-v4',now()-interval '1 hour');
 INSERT INTO conf80_lock_ledger VALUES ('old',now()-interval '2 hours',20000,81),('new',now()-interval '10 minutes',20000,81);
 INSERT INTO bq_frozen(revision,mint,snapshot) VALUES ('bq-rolling-v2','old','{"score":null}');
 INSERT INTO bq_research_receipts(event_id,mint,source,observed_at,received_at,evidence) VALUES
   (1,'new','rank',now()-interval '11 minutes',now()-interval '10 minutes 50 seconds','{"holders":100,"smart":9,"buy":0.6,"swaps":100,"bots":0.1,"bundlers":0.1,"top10":0.2}'),
   (2,'new','info',now()-interval '11 minutes',now()-interval '1 minute','{"holders":100,"smart":9,"buy":0.6,"swaps":100,"bots":0.1,"bundlers":0.1,"top10":0.2}');
 INSERT INTO token_score_history VALUES (3,'candidate','info',now(),50,100,8,0.6,0.1,0.2,'{"swaps1h":100,"botDegenRate":0.1}');
 `);
 const db=drizzle(pg) as unknown as AppDb;
 await journal(db,["3"]);
 expect((await pg.query("SELECT event_id FROM bq_research_receipts WHERE event_id=3")).rows.length).toBe(1);
 expect(await enrollProspective(db)).toBe(1);
 expect(await enrollProspective(db)).toBe(0);
 const result=await readProspective(db);
 expect(result.stats.eligible).toBe(1);expect(result.stats.strict_numeric).toBe(1);
 expect(result.rows[0].snapshot.partialMax).toBe(40);expect(result.rows[0].snapshot.bqSourcesCount).toBe(1);
 expect((await pg.query("SELECT snapshot FROM bq_frozen WHERE revision='bq-rolling-v2'")).rows).toEqual([{snapshot:{score:null}}]);
 await pg.exec(`INSERT INTO tokens VALUES ('at','AT',jsonb_build_object('at',extract(epoch from clock_timestamp())*1000,'src','info','buyPressure',.6,'swaps1h',100,'botDegenRate',.1,'bundlerRate',.1,'top10Rate',.2),clock_timestamp());
 INSERT INTO conf80_lock_ledger VALUES ('at',clock_timestamp(),22000,82);`);
 await captureAtLock(db,["at"]);
 const captured=await pg.query("SELECT snapshot FROM bq_frozen WHERE revision='bq-lock-fallback-v4' AND mint='at'");
 expect(captured.rows.length).toBe(1);
 expect((captured.rows[0] as {snapshot:{reason:string}}).snapshot.reason).toBe("cache_captured");
 }finally{await pg.close();}
},30000);
