import { it,expect,vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import * as schema from "@/lib/db/schema";
import { fetchPumpTheses,loadPumpTheses,parsePumpTheses,PUMP_DAILY_LIMIT,pumpLockCandidates,runPumpLockCollection } from "@/lib/research/pump-theses";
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
    await pg.exec(readFileSync("db/migrations/0071_pump_lock_research.sql","utf8"));
    await pg.exec("INSERT INTO tokens SELECT 'mint'||n FROM generate_series(1,305) n");
    const call=vi.fn(async():Promise<PumpResult>=>({providerStatus:200,requestedKind:"theses",actualKind:"theses",cost:"4",left:"20",error:null,data:{theses:[{text:"AI community project"}]}}));
    expect((await fetchPumpTheses(db,"unknown","test",call)).limited).toBe(true);
    expect((await fetchPumpTheses(db,"mint1","test",call)).view.items).toHaveLength(1);
    expect((await fetchPumpTheses(db,"mint1","test",call)).limited).toBe(true);
    await pg.exec("INSERT INTO keel_pump_thesis_attempts(day,slot,mint) SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date,n,'mint'||n FROM generate_series(2,299) n");
    expect(PUMP_DAILY_LIMIT).toBe(300);
    expect((await fetchPumpTheses(db,"mint300","test",call)).limited).toBe(false);
    expect((await fetchPumpTheses(db,"mint301","test",call)).limited).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
    expect((await loadPumpTheses(db,"mint1",Date.now()-60000)).items).toHaveLength(0);
    expect((await loadPumpTheses(db,"mint1")).items).toHaveLength(1);
    await pg.exec(`CREATE TABLE conf80_locks(mint text,locked_at timestamptz);
      INSERT INTO conf80_locks VALUES ('mint301',now()-interval '1 hour'),('mint1',now()-interval '1 hour'),('mint302',now()-interval '5 minutes'),('mint303',now()+interval '1 hour'),('mint304',now()-interval '3 hours');
      INSERT INTO keel_pump_thesis_attempts(day,slot,mint,status,attempted_at,trigger_kind) VALUES
        ((now() AT TIME ZONE 'Asia/Kolkata')::date-1,1,'mint304','provider_error',now()-interval '1 day','milestone');`);
    expect((await pumpLockCandidates(db,10)).map(x=>x.mint)).toEqual(["mint302","mint301","mint304"]);
    const stale=await pg.query("SELECT count(*)::int AS n FROM keel_pump_thesis_attempts WHERE status='pending'");
    expect(Number((stale.rows[0] as {n:number}).n)).toBe(298);
  }finally{await pg.close();}
},60000);


it("does not make a paid automatic call without a reported balance",async()=>{
  const fetcher=vi.fn(async()=>new Response("{}"));
  expect(await readPump("test","mint","theses",fetcher,true)).toMatchObject({providerStatus:402,data:null});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("uses the shared cap when balance is not reported but honors an explicit low balance",async()=>{
  const fetcher=vi.fn(async()=>new Response("{\"theses\":[]}"));
  expect(await readPump("test","mint","theses",fetcher)).toMatchObject({providerStatus:200});
  expect(fetcher).toHaveBeenCalledTimes(2);
  const low=vi.fn(async()=>new Response("{}",{headers:{"x-credits-remaining":"3"}}));
  expect(await readPump("test","mint","theses",low)).toMatchObject({providerStatus:402});
  expect(low).toHaveBeenCalledTimes(1);
});

it("expires stale reservations without deleting evidence or reusing their daily slots",async()=>{
  const pg=new PGlite(); const db=drizzle(pg,{schema});
  vi.stubEnv("PUMPFOMO_API_KEY","test");vi.stubEnv("PUMPFOMO_AUTO_DISABLED","0");
  try {
    await pg.exec("CREATE TABLE tokens(mint text PRIMARY KEY); CREATE TABLE conf80_locks(mint text,locked_at timestamptz); CREATE TABLE pipeline_runs(route text PRIMARY KEY,started_at timestamptz,finished_at timestamptz)");
    for(const path of ["0069_manual_pump_theses.sql","0070_pump_milestone_research.sql","0071_pump_lock_research.sql"])await pg.exec(readFileSync("db/migrations/"+path,"utf8"));
    await pg.exec(`INSERT INTO tokens VALUES ('stale'),('fresh'); INSERT INTO conf80_locks VALUES ('stale',now()-interval '1 hour'),('fresh',now()-interval '1 minute');
      INSERT INTO keel_pump_thesis_attempts(day,slot,mint,attempted_at) VALUES ((now() AT TIME ZONE 'Asia/Kolkata')::date,1,'stale',now()-interval '11 minutes');`);
    const call=vi.fn(async():Promise<PumpResult>=>({providerStatus:200,requestedKind:"theses",actualKind:"theses",cost:"4",left:null,error:null,data:{theses:[{text:"community story"}]}}));
    expect(await runPumpLockCollection(db,call)).toMatchObject({expired:1,attempted:1,saved:1,dailyLimit:300});
    expect((await loadPumpTheses(db,"stale")).status).toBe("interrupted");
    expect((await loadPumpTheses(db,"fresh")).status).toBe("ok");
    expect(call).toHaveBeenCalledTimes(1);
    expect((await fetchPumpTheses(db,"stale","test",call)).limited).toBe(true);
  }finally{vi.unstubAllEnvs();await pg.close();}
},60000);

it("limits paid fallback candidates to verified recent empty FOMO observations, missing schema fails closed",async()=>{
 const pg=new PGlite();const db=drizzle(pg,{schema});
 try{
  await pg.exec("CREATE TABLE tokens(mint text PRIMARY KEY); CREATE TABLE conf80_locks(mint text,locked_at timestamptz)");
  for(const path of ["0069_manual_pump_theses.sql","0070_pump_milestone_research.sql","0071_pump_lock_research.sql"])await pg.exec(readFileSync("db/migrations/"+path,"utf8"));
  await pg.exec(`INSERT INTO tokens VALUES ('empty'),('nonempty'),('failed'),('stale'),('unknown'),('future'),('missing');
    INSERT INTO conf80_locks SELECT mint,now()-interval '1 hour' FROM tokens;`);
  expect(await pumpLockCandidates(db,10,false)).toHaveLength(7);
  await expect(pumpLockCandidates(db,10,true)).rejects.toThrow();
  await pg.exec(`CREATE TABLE keel_research_watch(mint text PRIMARY KEY,last_attempt_at timestamptz,status text,thesis_count integer);
    INSERT INTO keel_research_watch VALUES
      ('empty',now()-interval '5 minutes','ok',0),('nonempty',now(),'ok',1),
      ('failed',now(),'provider_error',0),('stale',now()-interval '2 hours','ok',0),
      ('unknown',now(),'ok',NULL),('future',now()+interval '3 minutes','ok',0);`);
  expect((await pumpLockCandidates(db,10,true)).map(row=>row.mint)).toEqual(["empty"]);
 }finally{await pg.close();}
},60000);
