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
