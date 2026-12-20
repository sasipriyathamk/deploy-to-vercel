import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { it,expect,vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
import { runGmgnStep } from "@/lib/gmgn/step";

it("keeps rank history on its own clock across frequent cache refreshes", async()=>{
  const client=new PGlite();
  const db=drizzle(client,{schema});
  vi.stubEnv("GMGN_API_KEY","test");
  vi.stubEnv("VERCEL_ENV","production");
  vi.stubGlobal("fetch",async()=>Response.json({code:0,data:{
    rank:[{address:"baseline",market_cap:30000,holder_count:60}]
  }}));
  try {
    await applyMigrations(db);
    await client.exec(`
      INSERT INTO tokens (mint,symbol,status,score,confidence,last_mcap_usd,gmgn_at)
        VALUES ('baseline','BQ','watching',50,65,30000,now());
      INSERT INTO token_score_history(mint,source,observed_at)
        VALUES ('baseline','rank',now()-interval '6 minutes'),('baseline','watch',now());
    `);
    const first=await runGmgnStep(db,Date.now()+60000);
    expect(first.history).toBe(1);
    await client.exec("UPDATE gmgn_state SET v='0' WHERE k='last_list_at'");
    const second=await runGmgnStep(db,Date.now()+60000);
    expect(second.listed).toBe(1);
    expect(second.history).toBe(0);
    expect((await client.query("SELECT mint FROM bq_receipts")).rows).toEqual([{mint:"baseline"}]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await client.close();
  }
},60000);
