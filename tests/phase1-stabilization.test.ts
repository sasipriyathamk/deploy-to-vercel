import { describe, expect, it, vi, afterEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { tryParseLease, releaseParseLease } from "@/lib/logic/parse-lease";
import { duePostStages } from "@/lib/post-poll";
import { tryWalletLease, releaseWalletLease } from "@/lib/db/repo";
import type { AppDb } from "@/lib/db";
import { aiFailOpen } from "@/lib/engine.mjs";
afterEach(()=>vi.unstubAllEnvs());
describe("Phase 1 stabilization",()=>{
 it("never admits a second wallet worker within the maximum first-worker lifetime",async()=>{
   const pg=new PGlite();
   try{
     const db=drizzle(pg) as unknown as AppDb;
     expect(await tryWalletLease(db,"first")).toBe(true);
     await db.execute(sql`UPDATE wallet_poll_lock SET locked_at=now()-interval '120 seconds'`);
     expect(await tryWalletLease(db,"second")).toBe(false);
     await db.execute(sql`UPDATE wallet_poll_lock SET locked_at=now()-interval '261 seconds'`);
     expect(await tryWalletLease(db,"second")).toBe(true);
     await releaseWalletLease(db,"first");
     expect(await tryWalletLease(db,"third")).toBe(false);
     await releaseWalletLease(db,"second");
     expect(await tryWalletLease(db,"third")).toBe(true);
   }finally{await pg.close()}
 });
 it("post work is due fairly and a recent receipt does not rerun",()=>{
   const now=Date.now();
   const all=duePostStages(now,new Map());
   expect(all).toHaveLength(12);
   expect(all).toContain("post:confidence-v2");
   expect(all).toContain("post:lifecycle-research");
   const receipts=new Map(all.map(name=>[name,now]));
   expect(duePostStages(now+60_000,receipts)).toEqual([]);
   receipts.set("post:sniper-hold",now-10*60_000);
   expect(duePostStages(now,receipts)).toEqual(["post:sniper-hold"]);
 });
 it("parse lease outlives the invocation and an old holder cannot finish its successor",async()=>{
   const pg=new PGlite();
   try{
     await pg.exec("CREATE TABLE pipeline_runs(route text PRIMARY KEY,started_at timestamptz NOT NULL,finished_at timestamptz)");
     const db=drizzle(pg) as unknown as AppDb;
     const first=await tryParseLease(db);expect(first).toBeTruthy();
     await db.execute(sql`UPDATE pipeline_runs SET started_at=now()-interval '240 seconds' WHERE route='parse'`);
     expect(await tryParseLease(db)).toBeNull();
     await db.execute(sql`UPDATE pipeline_runs SET started_at=now()-interval '261 seconds' WHERE route='parse'`);
     const second=await tryParseLease(db);expect(second).toBeTruthy();
     await releaseParseLease(db,first!);
     expect(await tryParseLease(db)).toBeNull();
     await releaseParseLease(db,second!);
     expect(await tryParseLease(db)).toBeTruthy();
   }finally{await pg.close()}
 });
 it("last unsuccessful attempts yield to untouched due stages without falsely marking success",()=>{
   const now=Date.now();
   const all=duePostStages(now,new Map(),new Map([["post:priority-prices",now-1000]]));
   expect(all.at(-1)).toBe("post:priority-prices");
   expect(all).toHaveLength(12);
   expect(all).toContain("post:confidence-v2");
   expect(all).toContain("post:lifecycle-research");
 });
 it("runtime flag is false for false env and absent value",()=>{
   vi.stubEnv("KEEL_AI_FAIL_OPEN","false");expect(aiFailOpen()).toBe(false);
   vi.stubEnv("KEEL_AI_FAIL_OPEN",undefined);expect(aiFailOpen()).toBe(false);
 });
 it("history flag migration only annotates exact frozen missing liquidity; preserves rows and is idempotent",async()=>{
   const pg=new PGlite();
   try{
     await pg.exec(`CREATE TABLE conf80_lock_ledger(mint text primary key,first_locked_at timestamptz,first_liq_usd float8);
       CREATE TABLE capture_snapshots(id bigint primary key,mint text,kind text,decision jsonb,keel_state jsonb);
       INSERT INTO conf80_lock_ledger VALUES('missing','2026-12-28 00:00:00+00',NULL),('present','2026-12-28 00:00:00+00',9000),('gap','2026-12-31 00:00:00+00',NULL),('unverified','2026-12-28 00:00:00+00',NULL);
       INSERT INTO capture_snapshots VALUES(1,'missing','lock','{"locked_at":"2026-12-28T00:00:00Z"}','{"liq_usd":null}'),
       (2,'present','lock','{"locked_at":"2026-12-28T00:00:00Z"}','{"liq_usd":9000}'),
       (3,'gap','lock','{"locked_at":"2026-12-31T00:00:00Z"}','{"liq_usd":null}'),
       (4,'unverified','lock','{"locked_at":"2026-12-28T00:00:01Z"}','{"liq_usd":null}');`);
     const migration=readFileSync("db/migrations/0084_phase1_lock_audit_flags.sql","utf8");
     await pg.exec(migration);await pg.exec(migration);
     expect((await pg.query("SELECT mint,flag_code FROM conf80_lock_audit_flags")).rows).toEqual([{mint:"missing",flag_code:"ENTRY_LIQ_MISSING"}]);
     expect((await pg.query("SELECT count(*)::int AS n FROM conf80_lock_ledger")).rows).toEqual([{n:4}]);
   }finally{await pg.close()}
 });
});
