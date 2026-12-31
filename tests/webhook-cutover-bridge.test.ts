import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach,describe,expect,it,vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { applyMigrations } from "@/lib/db/migrate";
const h=vi.hoisted(()=>({getDb:vi.fn(),after:vi.fn()}));
vi.mock("@/lib/db/index",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/db/index")>(),getDb:h.getDb}));
vi.mock("next/server",async(importOriginal)=>({...await importOriginal<typeof import("next/server")>(),after:h.after}));
import {POST} from "@/app/api/webhooks/helius/route";
const wallet="STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk",mint="DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const event={signature:"cutover-signature",slot:10,timestamp:1_700_000_000,source:"PUMP_FUN",feePayer:wallet,transactionError:null,instructions:[{programId:"6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"}],accountData:[{account:wallet,nativeBalanceChange:-500_000_000,tokenBalanceChanges:[]},{account:"token-account",nativeBalanceChange:0,tokenBalanceChanges:[{mint,userAccount:wallet,rawTokenAmount:{tokenAmount:"1000000",decimals:6}}]}]};
const request=(secret="fixture")=>new Request("https://fixture.invalid/api/webhooks/helius",{method:"POST",headers:{authorization:`Bearer ${secret}`,"content-type":"application/json"},body:JSON.stringify([event])});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks()});
describe("cutover bridge preserves raw collection",()=>{
 it("explicit mode keeps authenticated real ingest and idempotent durable queue; never schedules inline worker/provider",async()=>{
  const pg=new PGlite();const db=drizzle(pg,{schema});await applyMigrations(db);
  const fetch=vi.fn(()=>Promise.reject(new Error("offline fixture forbids provider HTTP")));vi.stubGlobal("fetch",fetch);
  vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","1");vi.stubEnv("HELIUS_WEBHOOK_SECRET","fixture");h.getDb.mockResolvedValue(db);
  try{
   await pg.query("INSERT INTO wallets(address,label,enabled) VALUES($1,'fixture',true) ON CONFLICT(address) DO UPDATE SET enabled=true",[wallet]);
   const denied=request("wrong");expect((await POST(denied)).status).toBe(401);expect(denied.bodyUsed).toBe(false);expect(h.getDb).not.toHaveBeenCalled();
   const r=await POST(request());expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,received:1,stored:1,queued:1,inlineQueueDeferred:true});
   const duplicate=await POST(request());expect(duplicate.status).toBe(200);expect(await duplicate.json()).toMatchObject({ok:true,stored:0,queued:0,inlineQueueDeferred:true});
   expect((await pg.query("SELECT signature FROM raw_events WHERE signature='cutover-signature'")).rows).toEqual([{signature:"cutover-signature"}]);
   expect((await pg.query("SELECT type,status FROM pipeline_jobs WHERE payload->>'signature'='cutover-signature'")).rows).toEqual([{type:"parse",status:"pending"}]);
   expect((await pg.query("SELECT mint FROM tokens WHERE mint=$1",[mint])).rows).toEqual([]);
   expect(h.after).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
   // Turn off explicit bridge flag: unchanged normal route schedules the follow-up.
   vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","");const normal=await POST(request());expect(normal.status).toBe(200);expect(await normal.json()).not.toHaveProperty("inlineQueueDeferred");expect(h.after).toHaveBeenCalledTimes(1);
  }finally{await pg.close()}
 },120000);
});
