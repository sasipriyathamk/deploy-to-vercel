import {expect,it} from "vitest";
import {pacedAllowance} from "@/lib/research/fomo-schedule";
it("paces four-call windows across the UTC day with no over-admission",()=>{
 const day=Date.UTC(2027,0,1);
 expect(pacedAllowance(40,day)).toBe(4);
 expect(pacedAllowance(40,day+2.4*3600000)).toBe(8);
 expect(pacedAllowance(40,day+86399999)).toBe(40);
 expect(pacedAllowance(40,day+86400000)).toBe(4);
 expect(pacedAllowance(0,day)).toBe(0);
 expect(pacedAllowance(3,day)).toBe(3);
});
import {vi} from "vitest";
import {fomoGet} from "@/lib/fomo/client";
import type {AppDb} from "@/lib/db";
it("does not let independent readers consume the automatic queue budget",async()=>{
 vi.stubEnv("FOMO_COLLECTION_ENABLED","1");
 vi.stubEnv("FOMO_PROVIDER_ENABLED","1");
 const execute=vi.fn();
 try{
  expect(await fomoGet({execute} as unknown as AppDb,"/feed/token/thesis",{},Date.now()+5000)).toEqual({ok:false,reason:"queue_only"});
  expect(execute).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();}
});
