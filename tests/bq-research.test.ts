import { expect,it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { sourceCoverage,outcome,enrollResearch,researchCoverage } from "@/lib/buyer-quality/research";
import * as schema from "@/lib/db/schema";
it("never counts late receipts or mixes provider baselines",()=>{
  const at=1e9,m=60000;
  const row={holders:100,smart:20,buy:.6,swaps:100,bots:.1,bundlers:.1,top10:.2,source:"rank",at:at-m,received:at-m};
  expect(sourceCoverage([row,{...row,source:"info",at:at-31*m,received:at-30*m}],at)[0].score).toBeNull();
  expect(sourceCoverage([row,{...row,at:at-31*m,received:at+1}],at)[0].score).toBeNull();
  expect(sourceCoverage([row,{...row,at:at-31*m,received:at-30*m}],at)[0].score).not.toBeNull();
  expect(outcome([{at:at+5*m,received:at+5*m,price:2,mc:20,source:"dex"}],at,5,at+5*m,1).multiple).toBe(2);
  expect(outcome([],at,5,at+11*m,1).status).toBe("Missing");
});
it("enrolls only prospective first locks and reads bounded evidence",async()=>{
  const c=new PGlite();
  try {
    await c.exec(`CREATE TABLE bq_cohorts(revision text primary key,started_at timestamptz default clock_timestamp());
      CREATE TABLE conf80_lock_ledger(mint text primary key,first_locked_at timestamptz,first_entry_mcap_usd float8,first_entry_price_usd float8,first_liq_usd float8,first_confidence int,first_seen_at timestamptz);
      CREATE TABLE tokens(mint text primary key,symbol text);
      CREATE TABLE raw_events(mint text,side text,wallet text,err bool,block_time timestamptz,sol_delta float8);`);
    await c.exec(readFileSync("db/migrations/0065_bq_research.sql","utf8"));
    const db=drizzle(c,{schema});
    expect(await enrollResearch(db)).toBe(0);
    await c.exec(`UPDATE bq_cohorts SET started_at=now()-interval '1 hour';
      INSERT INTO conf80_lock_ledger VALUES ('new',now()-interval '20 minutes',20000,1,5000,90,now()-interval '30 minutes'),('old',now()-interval '2 hours',20000,1,5000,90,now()-interval '3 hours');
      INSERT INTO bq_research_quotes(mint,observed_at,received_at,source,evidence) VALUES ('new',now()-interval '15 minutes',now()-interval '15 minutes','dex','{"price":null,"mc":30000}'),('new',now()-interval '14 minutes',now()-interval '14 minutes','dex','{"price":2,"mc":40000}');
      INSERT INTO raw_events VALUES ('new','buy','private',false,now()-interval '25 minutes',2,now()-interval '24 minutes'),('new','buy','late',false,now()-interval '25 minutes',2,now());`);
    expect(await enrollResearch(db)).toBe(1);
    expect(await enrollResearch(db)).toBe(0);
    const result=await researchCoverage(db);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({mint:"new",walletBuys:1,uniqueBuyers:1,quoteCount:2,peak:2});
    expect(result.rows[0].outcomes[0].multiple).toBe(2);
  } finally {await c.close()}
},60000);
