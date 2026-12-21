import { it,expect,vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import * as schema from "@/lib/db/schema";
import { fetchPumpTheses,loadPumpTheses,parsePumpTheses,PUMP_DAILY_LIMIT } from "@/lib/research/pump-theses";
import { pumpEvidence } from "@/lib/research/ai-worker";
import type { PumpResult } from "@/lib/social-research/pump";
it("normalizes only source claims and timestamps, rejects unknown shape",()=>{
  const now=Date.now();
  const payload={data:{theses:[{id:"1",author:{username:"alice"},thesis:"AI community launch.",createdAt:Math.floor(now/1000)-5,marketCap:12000},{id:"2",author:{username:"alice"},thesis:"AI community launch."},{id:"3",text:"Price could rise.",createdAt:now+5000}]}};
  const items=parsePumpTheses(payload,now)!;
  expect(items).toHaveLength(2);expect(items[0].publishedAt).toBeLessThan(now);expect(items[1].publishedAt).toBeNull();
  expect(JSON.stringify(items)).not.toContain("marketCap");
  expect(parsePumpTheses({unexpected:[]})).toBeNull();
  expect(pumpEvidence({status:"ok",attemptedAt:now,savedAt:now,cost:"4",items},[])).toHaveLength(1);
  expect(pumpEvidence({status:"ok",attemptedAt:now,savedAt:now,cost:"4",items},["AI community launch."])).toHaveLength(0);
});
it("enforces shared slots, known mint and same-day dedup in the database",async()=>{
  const pg=new PGlite(); const db=drizzle(pg,{schema});
  try{
    await pg.exec("CREATE TABLE tokens(mint text PRIMARY KEY)");
    await pg.exec(readFileSync("db/migrations/0069_manual_pump_theses.sql","utf8"));
    await pg.exec("INSERT INTO tokens SELECT 'mint'||n FROM generate_series(1,8) n");
    const call=vi.fn(async():Promise<PumpResult>=>({providerStatus:200,requestedKind:"theses",actualKind:"theses",cost:"4",left:"20",error:null,data:{theses:[{text:"AI community project"}]}}));
    expect((await fetchPumpTheses(db,"unknown","test",call)).limited).toBe(true);
    expect((await fetchPumpTheses(db,"mint1","test",call)).view.items).toHaveLength(1);
    expect((await fetchPumpTheses(db,"mint1","test",call)).limited).toBe(true);
    for(let n=2;n<=PUMP_DAILY_LIMIT;n++)expect((await fetchPumpTheses(db,"mint"+n,"test",call)).limited).toBe(false);
    expect((await fetchPumpTheses(db,"mint7","test",call)).limited).toBe(true);
    expect(call).toHaveBeenCalledTimes(PUMP_DAILY_LIMIT);
    expect((await loadPumpTheses(db,"mint1",Date.now()-60000)).items).toHaveLength(0);
    expect((await loadPumpTheses(db,"mint1")).items).toHaveLength(1);
  }finally{await pg.close();}
},60000);
