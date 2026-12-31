import {expect,it} from "vitest";
import {keyedFallbackCap,providerCooldown,validBirdeyeMint} from "@/lib/provider-failure.mjs";
import {budgetPerMinute,minGapMs,exceedsProviderBudget} from "@/lib/budgets";
it("defaults keyed fallback OFF; allows only bounded explicit caps",()=>{
 expect(validBirdeyeMint("11111111111111111111111111111111")).toBe(true);expect(validBirdeyeMint("111111111111111111111111111111111")).toBe(false);
 expect(keyedFallbackCap({})).toBe(0);expect(keyedFallbackCap({KEEL_KEYED_FALLBACK_DAILY_CAP:"10"})).toBe(10);
 for(const value of ["-1","100","NaN","1.2","51"])expect(keyedFallbackCap({KEEL_KEYED_FALLBACK_DAILY_CAP:value})).toBe(0);
});
it("respects retry-after seconds/date and suppresses repeated 400s",()=>{
 expect(providerCooldown(429,"120")).toBe(120000);
 expect(providerCooldown(429,"Thu, 01 Jan 1970 00:02:00 GMT",0)).toBe(120000);
 expect(providerCooldown(429,null)).toBe(60000);expect(providerCooldown(400,null)).toBe(900000);
 expect(budgetPerMinute("coingecko")).toBe(15);expect(minGapMs("coingecko")).toBe(4000);
 expect(exceedsProviderBudget(NaN,20)).toBe(true);expect(exceedsProviderBudget(null,20)).toBe(true);
});

import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {providerFetch} from "@/lib/market";
import {vi} from "vitest";
it("optional DB cap/circuit survives repeated calls and denies expired deadlines",async()=>{
 const p=new PGlite(),db=drizzle(p,{schema});
 await applyMigrations(db);
 vi.stubEnv("KEEL_KEYED_FALLBACK_DAILY_CAP","1");
 const spy=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response("{}",{status:400}));
 try{
  await expect(providerFetch(db,"birdeye","https://fixture.invalid",{deadline:Date.now()-1})).rejects.toThrow();
  expect(spy).not.toHaveBeenCalled();
  expect((await providerFetch(db,"birdeye","https://fixture.invalid")).status).toBe(400);
  await expect(providerFetch(db,"birdeye","https://fixture.invalid")).rejects.toThrow();
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await p.query("SELECT admitted FROM provider_daily_admissions WHERE provider='birdeye'")).rows).toEqual([{admitted:1}]);
  expect((await p.query("SELECT backoff_until>now() AS backed_off FROM provider_slots WHERE provider='birdeye'")).rows).toEqual([{backed_off:true}]);
 }finally{spy.mockRestore();vi.unstubAllEnvs();await p.close();}
},60000);
