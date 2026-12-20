import {it, expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {readFileSync} from "node:fs";
import {recordSeries} from "@/lib/diamond/journal";
import {study} from "@/lib/diamond/study";
import type {Series} from "@/lib/diamond/types";
import * as schema from "@/lib/db/schema";
it("saves immutable prospective evidence once and follows only after capture",async()=>{
  const client=new PGlite();
  try {
    await client.exec(readFileSync("db/migrations/0063_diamond.sql","utf8"));
    const db=drizzle(client,{schema});
    const now=Date.now();
    const s: Series={mint:"test",symbol:"TEST",samples:[
      {at:new Date(now-86400000).toISOString(),mc:20000,liq:6000,source:"Lock",lock:true},
      {at:new Date(now-600000).toISOString(),mc:25000,liq:6000,source:"Quote"},
      {at:new Date(now-180000).toISOString(),mc:28000,liq:7000,source:"Quote"},
      {at:new Date(now-60000).toISOString(),mc:32000,liq:8000,source:"Quote"},
    ]};
    expect((await recordSeries(db,[s],now)).saved).toBe(2);
    expect((await recordSeries(db,[s],now)).saved).toBe(0);
    const r=await study(db);
    expect(r).toHaveLength(1);
    expect(r[0].entry_mc).toBe(32000);
    expect(r[0].count).toBe(0);
    const future=Date.now()+30000;
    s.samples.push({at:new Date(future).toISOString(),mc:64000,source:"Quote"});
    await recordSeries(db,[s],future);
    // Study reads as-of the current time. Force the follow-up to be elapsed
    // without fabricating the actual observation when running production.
    const rows=await client.query("select mc from diamond_followup");
    expect(rows.rows).toEqual([{mc:64000}]);
  } finally {await client.close()}
},60000);

it("wallet combinations exclude late-ingested buys and repeated same-mint signals",async()=>{
  const {walletPairs}=await import("@/lib/diamond/study");
  const client=new PGlite();
  try {
    await client.exec(`
      CREATE TABLE wallets(address text primary key);
      CREATE TABLE raw_events(mint text,wallet text,side text,err boolean,block_time timestamptz,ingested_at timestamptz);
      INSERT INTO wallets VALUES ('walletA'),('walletB'),('walletLate');
      INSERT INTO raw_events SELECT mint,wallet,'buy',false,now()-interval '5 minutes',
        CASE WHEN wallet='walletLate' THEN now()+interval '1 day' ELSE now()-interval '5 minutes' END
      FROM (VALUES ('m1'),('m2')) m(mint) CROSS JOIN (VALUES ('walletA'),('walletB'),('walletLate')) w(wallet);
    `);
    const captured=Date.now();
    const rows=[{mint:"m1",captured,count:2,hitAt:{2:1},firstBelow5k:null},{mint:"m2",captured,count:0,hitAt:{},firstBelow5k:null},{mint:"m1",captured:captured+1000,count:1,hitAt:{2:1},firstBelow5k:null}] as unknown as Awaited<ReturnType<typeof study>>;
    const pairs=await walletPairs(drizzle(client,{schema}),rows);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({matches:2,followed:1,doubles:1});
  } finally {await client.close()}
},60000);
