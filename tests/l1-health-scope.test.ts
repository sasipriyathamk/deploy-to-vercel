import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect,it } from "vitest";
import {describeReceipt,receiptRows,summarizeDueSample,loadHealth,EXPECTED_RECEIPT_MIN} from "@/lib/ui/phase3";
const now=Date.parse("2027-01-10T00:00:00Z"), minute=60_000;
it("lists expected and actual receipts, never claims success from completion",()=>{
 const rows=receiptRows([{route:"parse",started_at:new Date(now-minute),finished_at:new Date(now-2*minute)},{route:"poll",started_at:new Date(now-2*minute),finished_at:new Date(now-minute)},{route:"extra",started_at:new Date(now-2*minute),finished_at:new Date(now-minute)}],now);
 expect(Object.keys(EXPECTED_RECEIPT_MIN)).toHaveLength(11);
 expect(rows).toHaveLength(12);
 for(const route of ["cycle","post-poll"])expect(rows.find(r=>r.route===route)?.state.text).toMatch(/No stored receipt/);
 expect(rows.find(r=>r.route==="parse")?.state.text).toMatch(/running or interrupted/);
 expect(rows.find(r=>r.route==="poll")?.state.text).toMatch(/outcome unknown/);
 expect(rows.find(r=>r.route==="extra")?.state.text).toMatch(/cadence and outcome unknown/);
 expect(describeReceipt("parse",{route:"parse",started_at:new Date(now-20*minute),finished_at:null},now).tone).toBe("reject");
 expect(describeReceipt("parse",{route:"parse",started_at:new Date(now-21*minute),finished_at:new Date(now-20*minute)},now).tone).toBe("reject");
 expect(describeReceipt("parse",{route:"parse",started_at:new Date(now+minute),finished_at:null},now).text).toMatch(/Clock error/);
 expect(describeReceipt("parse",{route:"parse",started_at:"bad",finished_at:null},now).text).toMatch(/Clock error/);
 expect(receiptRows(null,now).every(r=>r.state.text.includes("lookup failed"))).toBe(true);
});
it("caps due samples and refuses malformed or out-of-window clocks",()=>{
 expect(summarizeDueSample(null,now)).toBeNull();
 expect(summarizeDueSample([{run_after:new Date(now+1)}],now)).toBeNull();
 expect(summarizeDueSample([{run_after:"bad"}],now)).toBeNull();
 expect(summarizeDueSample([],now)).toEqual({n:0,capped:false,oldest:null});
 expect(summarizeDueSample(Array.from({length:101},(_,i)=>({run_after:new Date(now-i*minute)})),now)).toEqual({n:100,capped:true,oldest:new Date(now-100*minute)});
});
it("uses real bounded due and creation cohorts, independent failed reads stay unknown",async()=>{
 const pg=new PGlite();
 try{
 const db=drizzle(pg);
 await pg.exec(`
 CREATE TABLE pipeline_runs(route text primary key,started_at timestamptz,finished_at timestamptz);
 CREATE TABLE pipeline_jobs(status text,type text,created_at timestamptz,run_after timestamptz);
 CREATE INDEX pipeline_jobs_status_run ON pipeline_jobs(status,run_after);
 CREATE TABLE provider_calls(provider text,status int,created_at timestamptz);
 CREATE TABLE raw_events(ingested_at timestamptz);
 CREATE TABLE tokens(first_seen_at timestamptz);
 CREATE TABLE conf80_locks(locked_at timestamptz);
 INSERT INTO pipeline_runs VALUES ('parse','2027-01-09 23:59Z','2027-01-09 23:58Z');
 INSERT INTO pipeline_jobs SELECT 'pending','parse_rpc','2027-01-08','2027-01-09'::timestamptz+i*interval '1 minute' FROM generate_series(1,101)i;
 INSERT INTO pipeline_jobs VALUES ('pending','old','2026-11-01','2026-11-01'),('pending','recheck','2027-01-09 23:00Z','2027-01-10 01:00Z'),('running','parse_rpc','2027-01-09 22:00Z','2027-01-09 22:01Z'),('running','future','2027-01-09 23:00Z','2027-01-10 02:00Z'),('done','done_type','2027-01-09 23:00Z','2027-01-09 23:00Z'),('pending','future_creation','2027-01-11','2027-01-11');
 INSERT INTO provider_calls VALUES ('p',200,'2027-01-09 23:01Z'),('p',429,'2027-01-09 23:02Z'),('p',null,'2027-01-09 23:03Z'),('p',0,'2027-01-09 23:04Z'),('p',500,'2027-01-11');
 INSERT INTO raw_events VALUES ('2027-01-09 23:45Z'),('2027-01-11');
 `);
 const h=await loadHealth(db as never,now);
 expect(h.pending).toEqual({n:100,capped:true,oldest:new Date("2027-01-09T00:01Z")});
 expect(h.running).toEqual({n:1,capped:false,oldest:new Date("2027-01-09T22:01Z")});
 expect(h.queue?.length).toBe(4);
 expect(h.queue?.some(r=>r.type==="recheck")).toBe(true);
 expect(h.queue?.some(r=>r.type==="old"||r.type==="future_creation")).toBe(false);
 expect(h.provider?.[0]).toMatchObject({provider:"p",n:4,errors:1,unknown:2});
 expect(new Date(h.data?.raw as string).toISOString()).toBe("2027-01-09T23:45:00.000Z");
 expect(h.runs.find(r=>r.route==="parse")?.state.text).toMatch(/running or interrupted/);
 await pg.exec("ALTER TABLE pipeline_jobs RENAME TO unavailable_jobs");
 const failed=await loadHealth(db as never,now);
 expect(failed.queue).toBeNull();expect(failed.pending).toBeNull();expect(failed.running).toBeNull();expect(failed.provider).not.toBeNull();
 }finally{await pg.close();}
},30000);
