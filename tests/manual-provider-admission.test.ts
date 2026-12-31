import { describe, it, expect, vi, afterEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { reserveManualProvider, admitManualProvider } from "@/lib/manual-provider-admission";
import type { AppDb } from "@/lib/db";
import { ensureV1TokenIntel } from "@/lib/v1/intel";
const h = vi.hoisted(() => ({ getDb:vi.fn(), ai:vi.fn(), snap:vi.fn(), thesis:vi.fn(), detail:vi.fn() }));
vi.mock("@/lib/db/index",()=>({getDb:h.getDb}));
vi.mock("@/lib/ai/token-ai",()=>({runTokenAi:h.ai}));
vi.mock("@/lib/v1/research-snapshots",()=>({captureResearchSnapshot:h.snap}));
vi.mock("@/lib/v1/thesis-ai",()=>({generateV1ThesisVerdict:h.thesis}));
vi.mock("@/lib/v1/public-observations",()=>({loadV1PublicDetail:h.detail}));
import { GET as ai } from "@/app/api/token-ai/[mint]/route";
import { POST as snap } from "@/app/api/v1/tokens/[mint]/refresh-latest/route";
import { POST as thesis } from "@/app/api/v1/tokens/[mint]/thesis/route";
import { GET as detail } from "@/app/api/v1/tokens/[mint]/route";
const mint="So11111111111111111111111111111111111111112";
const ctx={params:Promise.resolve({mint})};
const req=(code?:string)=>new Request("https://example.test/api/test",{headers:code?{"x-keel-passcode":code}:{}});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();vi.unstubAllGlobals();});
describe("interactive provider admission",()=>{
 it("all three route entry points reject unauthorized without any storage/provider calls",async()=>{
   vi.stubEnv("KEEL_WRITE_PASSCODE","private-code");vi.stubEnv("CRON_SECRET","");
   for(const route of [ai,snap,thesis])expect((await route(req(),ctx)).status).toBe(401);
   expect(h.getDb).not.toHaveBeenCalled();expect(h.ai).not.toHaveBeenCalled();expect(h.snap).not.toHaveBeenCalled();expect(h.thesis).not.toHaveBeenCalled();
 });
 it("fails closed if auth absent or admission storage unavailable",async()=>{
   vi.stubEnv("KEEL_WRITE_PASSCODE","");vi.stubEnv("CRON_SECRET","");
   expect((await ai(req(),ctx)).status).toBe(401);expect(h.getDb).not.toHaveBeenCalled();
   vi.stubEnv("KEEL_WRITE_PASSCODE","private-code");
   h.getDb.mockRejectedValueOnce(new Error("storage down"));
   expect((await ai(req("private-code"),ctx)).status).toBe(503);
   expect(h.ai).not.toHaveBeenCalled();
 });
 it("global concurrent cap using real local PostgreSQL-compatible SQL; no refund",async()=>{
   const pg=new PGlite();try{
    await pg.exec(readFileSync("db/migrations/0081_phase1_paid_route_guard.sql","utf8"));
    const db=drizzle(pg);
    const outcomes=await Promise.all(Array.from({length:12},()=>reserveManualProvider(db as unknown as AppDb)));
    expect(outcomes.filter(Boolean)).toHaveLength(3);
    expect(await reserveManualProvider(db as unknown as AppDb)).toBe(false);
    for(let i=3;i<20;i+=3){
      await pg.exec("UPDATE public.manual_provider_admissions SET short_started_at=statement_timestamp()-interval '6 minutes'");
      const next=await Promise.all(Array.from({length:3},()=>reserveManualProvider(db as unknown as AppDb)));
      expect(next.filter(Boolean)).toHaveLength(Math.min(3,20-i));
    }
    await pg.exec("UPDATE public.manual_provider_admissions SET short_started_at=statement_timestamp()-interval '6 minutes'");
    expect(await reserveManualProvider(db as unknown as AppDb)).toBe(false);
    await pg.exec("UPDATE public.manual_provider_admissions SET day_started_at=statement_timestamp()-interval '25 hours'");
    expect(await reserveManualProvider(db as unknown as AppDb)).toBe(true);
   } finally{await pg.close();}
 });
 it("authenticated capped routes do not dispatch",async()=>{
   vi.stubEnv("KEEL_WRITE_PASSCODE","private-code");
   h.getDb.mockResolvedValue({execute:vi.fn().mockResolvedValue({rows:[]})});
   for(const route of [ai,snap,thesis])expect((await route(req("private-code"),ctx)).status).toBe(429);
   expect(h.ai).not.toHaveBeenCalled();expect(h.snap).not.toHaveBeenCalled();expect(h.thesis).not.toHaveBeenCalled();
 });
 it("valid storage admission is accepted",async()=>{
   vi.stubEnv("KEEL_WRITE_PASSCODE","private-code");
   const db={execute:vi.fn().mockResolvedValue({rows:[{scope:"interactive-paid"}]})} as unknown as AppDb;
   expect(await admitManualProvider(req("private-code"),async()=>db)).toEqual({db});
 });
 it("authenticated admitted entry points dispatch each worker exactly once",async()=>{
   vi.stubEnv("KEEL_WRITE_PASSCODE","private-code");
   const execute=vi.fn().mockResolvedValue({rows:[{scope:"interactive-paid"}]});
   h.getDb.mockResolvedValue({execute});h.ai.mockResolvedValue({story:{ok:false,reason:"fixture"},verdict:{ok:false,reason:"fixture"}});
   h.snap.mockResolvedValue({social:"fixture",ai:"fixture",pump:"fixture"});
   h.thesis.mockResolvedValue({ok:true,thesis:{}});
   for(const route of [ai,snap,thesis])expect((await route(req("private-code"),ctx)).status).toBe(200);
   expect(h.ai).toHaveBeenCalledTimes(1);expect(h.snap).toHaveBeenCalledTimes(1);expect(h.thesis).toHaveBeenCalledTimes(1);
   expect(execute).toHaveBeenCalledTimes(3);
 });
 it("public GET ignores refresh=1, uses dedicated stored-only public loader and never admits provider actions",async()=>{
   const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
   h.getDb.mockResolvedValue({}); h.detail.mockResolvedValue({dev:null});
   expect((await detail(new Request("https://example.test?refresh=1"),ctx)).status).toBe(200);
   expect(h.detail).toHaveBeenCalledOnce();expect(h.detail).toHaveBeenCalledWith({},mint);
   expect(fetch).not.toHaveBeenCalled();expect(h.ai).not.toHaveBeenCalled();expect(h.snap).not.toHaveBeenCalled();expect(h.thesis).not.toHaveBeenCalled();
 });
 it("uncached intel returns stored unknown evidence, no network or writes",async()=>{
   const execute=vi.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[{gmgn:null,pair_created_at:null}]});
   const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
   const result=await ensureV1TokenIntel({execute} as unknown as AppDb,mint,{readOnly:true,forceRefresh:true});
   expect(execute).toHaveBeenCalledTimes(2);expect(fetch).not.toHaveBeenCalled();expect(result.dev.fetchedAt).toBeNull();
   expect(result.trueAge.trueCreatedAt).toBeNull();
 });
});
