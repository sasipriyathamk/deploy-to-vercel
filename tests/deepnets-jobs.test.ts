import { it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import type { AppDb } from "../src/lib/db";
import { requestCapture, claimCapture, finishCapture, saveCapture, loadCaptureCandidates, readCapture } from "../src/lib/ui/deepnets-jobs";
import { runRequestedCapture } from "../src/lib/ui/deepnets-server";
const mint="HPtB7L65mfTwd4UQEKW3Fo5G1ASijF2iAXQEnDFnBTXh";
const dead="AejoXuZM4ATs1bv2wk8iKiBUKNoBnxnnS4bzUDPxpump";
const text="Clean\nAnalysis from\n2h ago\n1,005\nHOLDERS\n4.2%\nTOP HOLDER\n27.7%\nTOP 10\n4.4% / 9\nTOP NETWORK\nLiquidity\nLiquidity ok: 99% of $17,636 liquidity is locked or burned";
it("queues active locks only, claims once, verifies lease, saves only confirmed structured evidence",async()=>{
  const pg=new PGlite();
  try{
    await pg.exec(`CREATE TABLE tokens(mint text PRIMARY KEY,symbol text,status text,last_mcap_usd float8,price_at timestamptz,discovery_source text);
      CREATE TABLE conf80_locks(mint text PRIMARY KEY,entry_confidence int,locked_at timestamptz);
      CREATE TABLE raw_events(mint text,wallet text,side text,err boolean);
      CREATE TABLE wallets(address text);
      INSERT INTO tokens VALUES ('${mint}','PSTR','watching',73000,now(),NULL),('${dead}','DEAD','watching',4900,now(),NULL);
      INSERT INTO conf80_locks VALUES ('${mint}',84,now()),('${dead}',84,now());`);
    await pg.exec(readFileSync("db/migrations/0046_keel_deepnets_reviews.sql","utf8"));
    await pg.exec(readFileSync("db/migrations/0059_deepnets_capture_jobs.sql","utf8"));
    const db=drizzle(pg) as unknown as AppDb;
    expect((await loadCaptureCandidates(db)).map(r=>r.mint)).toEqual([mint]);
    expect(await requestCapture(db,dead)).toBeNull();
    expect((await requestCapture(db,mint))?.state).toBe("queued");
    expect((await requestCapture(db,mint))?.state).toBe("queued");
    const claim=await claimCapture(db);
    expect(claim?.mint).toBe(mint);
    expect(await claimCapture(db)).toBeNull();
    expect(await finishCapture(db,mint,"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",null)).toBeNull();
    expect((await finishCapture(db,mint,claim!.lease,{url:"https://deepnets.ai/token/"+mint,text,visibleMintConfirmed:true}))?.state).toBe("draft");
    expect((await pg.query("SELECT * FROM keel_deepnets_reviews")).rows).toHaveLength(0);
    expect((await saveCapture(db,mint,false)).ok).toBe(true);
    expect((await readCapture(db,mint))?.state).toBe("saved");
    expect((await pg.query("SELECT * FROM keel_deepnets_reviews")).rows).toHaveLength(1);
    expect((await saveCapture(db,mint,false)).ok).toBe(false);
    expect(await loadCaptureCandidates(db)).toHaveLength(0);
  } finally{await pg.close()}
},90000);

it("production click captures only its mint, not earlier queued jobs, and returns a draft without another worker", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`CREATE TABLE tokens(mint text PRIMARY KEY,symbol text,status text,last_mcap_usd float8,price_at timestamptz,discovery_source text);
      CREATE TABLE conf80_locks(mint text PRIMARY KEY,entry_confidence int,locked_at timestamptz);
      CREATE TABLE raw_events(mint text,wallet text,side text,err boolean);
      CREATE TABLE wallets(address text);
      INSERT INTO tokens VALUES ('${mint}','PSTR','watching',73000,now(),NULL),('${dead}','OTHER','watching',12000,now(),NULL);
      INSERT INTO conf80_locks VALUES ('${mint}',88,now()),('${dead}',88,now());`);
    await pg.exec(readFileSync("db/migrations/0046_keel_deepnets_reviews.sql","utf8"));
    await pg.exec(readFileSync("db/migrations/0059_deepnets_capture_jobs.sql","utf8"));
    const db=drizzle(pg) as unknown as AppDb;
    await requestCapture(db, dead);
    let reads=0;
    const reader=async (requested:string)=>{
      reads++;
      expect(requested).toBe(mint);
      return {url:"https://deepnets.ai/token/"+requested,text,visibleMintConfirmed:true};
    };
    expect((await runRequestedCapture(db,mint,reader))?.state).toBe("draft");
    expect((await readCapture(db,dead))?.state).toBe("queued");
    expect((await runRequestedCapture(db,mint,reader))?.state).toBe("draft");
    expect(reads).toBe(1);
    expect((await pg.query("SELECT * FROM keel_deepnets_reviews")).rows).toHaveLength(0);
    // Failure is explicit and does not create safety evidence.
    expect((await runRequestedCapture(db,dead,async()=>{throw new Error("Deepnets public report unavailable (HTTP 429)")}))?.state).toBe("failed");
    expect((await readCapture(db,dead))?.failure).toContain("429");
    expect((await readCapture(db,dead))?.result).toBeNull();
  } finally { await pg.close(); }
},90000);
