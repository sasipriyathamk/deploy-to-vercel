import { it,expect,vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import * as schema from "@/lib/db/schema";
import { fetchPumpTheses,loadPumpTheses,parsePumpTheses,PUMP_DAILY_LIMIT,pumpMilestoneCandidates } from "@/lib/research/pump-theses";
import { pumpEvidence } from "@/lib/research/ai-worker";
import { readPump, type PumpResult } from "@/lib/social-research/pump";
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
    await pg.exec(readFileSync("db/migrations/0070_pump_milestone_research.sql","utf8"));
    await pg.exec("INSERT INTO tokens SELECT 'mint'||n FROM generate_series(1,105) n");
    const call=vi.fn(async():Promise<PumpResult>=>({providerStatus:200,requestedKind:"theses",actualKind:"theses",cost:"4",left:"20",error:null,data:{theses:[{text:"AI community project"}]}}));
    expect((await fetchPumpTheses(db,"unknown","test",call)).limited).toBe(true);
    expect((await fetchPumpTheses(db,"mint1","test",call)).view.items).toHaveLength(1);
    expect((await fetchPumpTheses(db,"mint1","test",call)).limited).toBe(true);
    await pg.exec("INSERT INTO keel_pump_thesis_attempts(day,slot,mint) SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date,n,'mint'||n FROM generate_series(2,99) n");
    expect(PUMP_DAILY_LIMIT).toBe(100);
    expect((await fetchPumpTheses(db,"mint100","test",call)).limited).toBe(false);
    expect((await fetchPumpTheses(db,"mint101","test",call)).limited).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
    expect((await loadPumpTheses(db,"mint1",Date.now()-60000)).items).toHaveLength(0);
    expect((await loadPumpTheses(db,"mint1")).items).toHaveLength(1);
    await pg.exec(`CREATE TABLE conf80_locks(mint text, hit_2x_at timestamptz);
      CREATE TABLE pro_suggested_alerts(mint text,entry_mcap float8,peak_mcap float8,entry_at timestamptz,peak_at timestamptz);
      CREATE TABLE keel_research_watch(mint text,reference_mc float8,reference_at timestamptz,enrolled_at timestamptz);
      CREATE TABLE keel_research_quotes(mint text,mc float8,observed_at timestamptz);
      CREATE TABLE market_quote_quarantine(mint text,observed_at timestamptz);
      INSERT INTO conf80_locks VALUES ('mint101',now()-interval '1 hour'),('mint1',now()-interval '1 hour');
      INSERT INTO pro_suggested_alerts VALUES ('mint102',10000,22000,now()-interval '2 hours',now()-interval '30 minutes'),('mint105',10000,22000,now()-interval '2 hours',now()-interval '30 minutes');
      INSERT INTO market_quote_quarantine VALUES ('mint105',now()-interval '30 minutes');
      INSERT INTO keel_research_watch VALUES ('mint103',10000,now()-interval '2 hours',now()-interval '2 hours'),('mint104',10000,now()-interval '2 hours',now()-interval '2 hours');
      INSERT INTO keel_research_quotes VALUES ('mint103',20100,now()-interval '10 minutes'),('mint104',19900,now()-interval '10 minutes');`);
    expect((await pumpMilestoneCandidates(db,10)).map(x=>x.mint)).toEqual(["mint101","mint102","mint103"]);
  }finally{await pg.close();}
},60000);


it("does not make a paid automatic call without a reported balance",async()=>{
  const fetcher=vi.fn(async()=>new Response("{}"));
  expect(await readPump("test","mint","theses",fetcher,true)).toMatchObject({providerStatus:402,data:null});
  expect(fetcher).toHaveBeenCalledTimes(1);
});
