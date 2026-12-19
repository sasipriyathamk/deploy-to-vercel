import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { catalog } from "../src/lib/validator/catalog";
import { inspect, hasUnexpected } from "../src/lib/validator/inspect";
import { validatorOrigin } from "../src/lib/validator/run";
function routes(dir:string):string[]{
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?routes(join(dir,e.name)):e.name==="route.ts"?[join(dir,e.name).replace(/^src\/app/,"").replace(/\/route.ts$/,"")]:[]);
}
describe("validation coverage",()=>{
  it("covers every API route and has unique observation identifiers",()=>{
    const paths=new Set(catalog.map(p=>p.route.split("?")[0]));
    expect(routes("src/app/api").filter(r=>!paths.has(r))).toEqual([]);
    expect(new Set(catalog.map(p=>p.id)).size).toBe(catalog.length);
    expect(catalog.filter(p=>p.route.startsWith("/api/cron/")).every(p=>p.mode==="cron")).toBe(true);
  });
  it("keeps provider-triggering GETs and mutations out of the live read list",()=>{
    expect(catalog.filter(p=>p.mode==="read"||p.mode==="protected").every(p=>p.method==="GET")).toBe(true);
    expect(catalog.filter(p=>p.route.startsWith("/api/token-ai")||p.route.startsWith("/api/token-fomo")).every(p=>p.mode==="premium")).toBe(true);
  });
  it("never mistakes valid zero and false for missing data",()=>{
    expect(inspect({zero:0,no:false}).total).toBe(0);
  });
  it("records missing, null, empty and placeholder with required severity",()=>{
    const f=inspect({zero:0,empty:null,hyphen:"—",blank:" ",items:[]},[{path:"missing"},{path:"empty"},{path:"zero",type:"number"}]);
    expect(f.required).toBe(2);
    expect(f.counts).toMatchObject({missing:1,null:1,placeholder:1,blank:1,empty_array:1});
    expect(hasUnexpected(f)).toBe(true);
  });
  it("labels expected nullable fields and samples without logging values",()=>{
    const f=inspect({job:null,name:"private example"},[],["job"]);
    expect(hasUnexpected(f)).toBe(false);
    expect(JSON.stringify(f)).not.toContain("private example");
    expect(inspect({items:Array.from({length:50},()=>null)}).truncated).toBe(true);
  });
  it("does not use a caller-supplied origin or probe production from preview",()=>{
    expect(validatorOrigin({VERCEL_ENV:"production"})).toBe("https://deploy-to-vercel-three.vercel.app");
    expect(validatorOrigin({NODE_ENV:"production",VERCEL_ENV:"preview",VERCEL_URL:"evil.example"})).toBeNull();
  });
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import * as schema from "@/lib/db/schema";
import { validationLog } from "@/lib/validator/read";
it("persists history, enforces bucket uniqueness and returns unobserved routes", async()=>{
  const pg=new PGlite();
  try{
    await pg.exec(readFileSync("db/migrations/0061_validator.sql","utf8"));
    const db=drizzle(pg,{schema});
    expect((await validationLog(db)).checks.every(c=>c.observation===null)).toBe(true);
    await pg.exec("INSERT INTO keel_validator_runs(id,bucket,state) VALUES ('00000000-0000-0000-0000-000000000001',now(),'complete')");
    await pg.exec(`INSERT INTO keel_validator_checks(run_id,check_id,status,duration_ms,findings) VALUES ('00000000-0000-0000-0000-000000000001','health','pass',10,'{"total":0}'::jsonb)`);
    await expect(pg.exec("INSERT INTO keel_validator_runs(id,bucket) SELECT '00000000-0000-0000-0000-000000000002',bucket FROM keel_validator_runs")).rejects.toThrow();
    const data=await validationLog(db);
    expect(data.run?.checks).toBe(1);
    expect(data.checks.find(c=>c.id==="health")?.observation?.status).toBe("pass");
    expect(data.checks.find(c=>c.id==="health")?.observation?.last_pass).toBeTruthy();
  }finally{await pg.close();}
});
