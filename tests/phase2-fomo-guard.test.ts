import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {fomoGet} from "@/lib/fomo/client";
import {reserveFomo,fomoCap} from "@/lib/fomo/admission";
import {expect,it,vi} from "vitest";
it("defaults outbound OFF, refreshes once after 401, and rejects exhausted durable cap",async()=>{
 const p=new PGlite(),db=drizzle(p,{schema});
 await applyMigrations(db);
 vi.stubEnv("FOMO_PRIVY_REFRESH_TOKEN","fixture-only");
 const spy=vi.spyOn(globalThis,"fetch");
 try{
  expect((await fomoGet(db,"/feed/token/thesis",{},Date.now()+1000)).ok).toBe(false);
  expect(spy).not.toHaveBeenCalled();
  vi.stubEnv("FOMO_PROVIDER_ENABLED","1");vi.stubEnv("FOMO_DAILY_CALL_CAP","2");vi.stubEnv("FOMO_PRIVY_DAILY_CALL_CAP","2");
  spy.mockResolvedValueOnce(Response.json({token:"fixture-access"})).mockResolvedValueOnce(new Response("{}",{status:401}))
     .mockResolvedValueOnce(Response.json({token:"fixture-refreshed"})).mockResolvedValueOnce(Response.json({responseObject:{items:[]}}));
  expect((await fomoGet(db,"/feed/token/thesis",{tokenAddress:"fixture"},Date.now()+10000)).ok).toBe(true);
  expect(spy).toHaveBeenCalledTimes(4);
  expect((await p.query("SELECT kind,admitted FROM fomo_daily_admissions ORDER BY kind")).rows).toEqual([{kind:"fomo",admitted:2},{kind:"fomo_privy",admitted:2}]);
  expect((await fomoGet(db,"/feed/token/thesis",{},Date.now()+10000)).ok).toBe(false);
  expect(spy).toHaveBeenCalledTimes(4);
  expect(await reserveFomo(db,"fomo",Date.now()-1)).toBe(false);
  vi.stubEnv("FOMO_DAILY_CALL_CAP","invalid");expect(fomoCap("fomo")).toBe(0);
 }finally{spy.mockRestore();vi.unstubAllEnvs();await p.close();}
},60000);
