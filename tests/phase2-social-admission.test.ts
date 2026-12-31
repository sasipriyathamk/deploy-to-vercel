import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {afterAll, beforeAll, expect,it,vi} from "vitest";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {guardedSocialFetch,socialProviderGate,admitSocialProvider} from "@/lib/social-research/provider-admission";
import {reserveAiModel} from "@/lib/ai/model-admission-db";
import {sql} from "drizzle-orm";
const pg=new PGlite(); const db=drizzle(pg,{schema});
beforeAll(()=>applyMigrations(db)); afterAll(()=>pg.close());
it("denies paid routes by default and shares durable quota/circuit",async()=>{
 vi.stubEnv("KEEL_MONID_FREE_DAILY_CAP","2");vi.stubEnv("KEEL_MONID_PAID_DAILY_CAP","0");vi.stubEnv("KEEL_WEB_RESEARCH_DAILY_CAP","0");
 try{
 const free=socialProviderGate("https://api.monid.ai/v1/run",{body:JSON.stringify({endpoint:"/free/x/search",maxCost:0})});
 expect(free).toEqual({name:"monid-free",limit:2});
 expect(socialProviderGate("https://api.monid.ai/v1/run",{body:JSON.stringify({endpoint:"/free/x/search"})})?.limit).toBe(0);
 const transport=vi.fn(async()=>new Response("slow",{status:429}));
 const guarded=guardedSocialFetch(db,transport);
 await expect(guarded("https://api.exa.ai/search")).rejects.toThrow("Provider cap");
 expect(transport).toHaveBeenCalledTimes(0);
 await guarded("https://api.monid.ai/v1/discover");
 await expect(guarded("https://api.monid.ai/v1/inspect")).rejects.toThrow("Provider cap");
 expect(transport).toHaveBeenCalledTimes(1);
 await db.execute(sql`UPDATE provider_slots SET backoff_until=NULL WHERE provider='monid-free'`);
 expect(await admitSocialProvider(db,free!)).toBe(true);
 expect(await admitSocialProvider(db,free!)).toBe(false);
 const unavailable={execute:vi.fn(async()=>{throw Error("DB unavailable")})} as unknown as typeof db;
 expect(await admitSocialProvider(unavailable,free!)).toBe(false);
 }finally{vi.unstubAllEnvs();}
});
it("unifies AI gateway aliases and fails closed on exhausted budget",async()=>{
 vi.stubEnv("KEEL_AI_MODEL_DAILY_CAP","1");
 try{
 expect(await reserveAiModel(db,"gateway","test-model")).toBe(true);
 await db.execute(sql`UPDATE provider_slots SET next_at=now()-interval '1 second' WHERE provider='ai:vercel-ai-gateway:test-model'`);
 expect(await reserveAiModel(db,"vercel-ai-gateway","test-model")).toBe(false);
 }finally{vi.unstubAllEnvs();}
});
