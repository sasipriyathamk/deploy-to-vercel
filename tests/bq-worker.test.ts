import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it,expect } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { journal,enroll } from "@/lib/buyer-quality/worker";
it("journals once and freezes the first 200 locks across retries",async()=>{
  const client=new PGlite();
  const db=drizzle(client,{schema});
  try {
    await applyMigrations(db);
    expect(await enroll(db,"v1")).toBe(0);
    await client.exec("INSERT INTO token_score_history(mint,source,momentum) VALUES ('1','rank',96)");
    await journal(db,["1"]);
    await journal(db,["1"]);
    await client.exec("INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd) SELECT i::text,clock_timestamp(),91,50000 FROM generate_series(1,205) i");
    for(let i=0;i<4;i++) expect(await enroll(db,"v1")).toBe(50);
    expect(await enroll(db,"v1")).toBe(0);
    expect((await client.query("SELECT snapshot->'decisions'->'B' b FROM bq_frozen WHERE mint='1'")).rows).toEqual([{b:true}]);
  } finally {await client.close();}
},30000);

it("keeps rolling past 200 and separates follow-up evidence from entry",async()=>{
  const { rollingStudy } = await import("@/lib/buyer-quality/worker");
  const { studyCoverage } = await import("@/lib/buyer-quality/coverage");
  const client = new PGlite();
  const db = drizzle(client,{schema});
  try {
    await applyMigrations(db);
    await enroll(db,rollingStudy);
    await client.exec(`
      UPDATE bq_cohorts SET started_at=now()-interval '2 hours';
      INSERT INTO conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd)
      SELECT i::text,now()-interval '1 hour',91,50000 FROM generate_series(1,205) i;
      INSERT INTO bq_receipts(event_id,mint,received_at,evidence)
      SELECT i,'1',ts,jsonb_build_object('id',i::text,'mint','1','source','live',
        'at',extract(epoch from ts)*1000,'holders',100,'smart',2,'swaps',100,
        'bots',0.1,'bundlers',0.01,'buy',0.5,'top10',0.01,'momentum',96)
      FROM (VALUES (1,now()-interval '60 minutes'),(2,now()-interval '30 minutes')) s(i,ts);
    `);
    for(let i=0;i<4;i++) expect(await enroll(db,rollingStudy)).toBe(50);
    expect(await enroll(db,rollingStudy)).toBe(5);
    const rows = await studyCoverage(db,false);
    expect(rows).toHaveLength(200);
    const row = rows.find(r=>r.mint==="1")!;
    expect(row.score).toBeNull();
    expect(row.checkpoints[2].score).toEqual(expect.any(Number));
  } finally {await client.close();}
},30000);
