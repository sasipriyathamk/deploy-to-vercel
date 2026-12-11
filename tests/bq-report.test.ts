import {expect,it} from "vitest";
import {evaluateLock,summarize} from "../src/lib/buyer-quality/report";
it("reprices a recovery before evaluating the next double",()=>{
  const entry={at:0,mint:"a",pool:"p",marketCap:100};
  const ticks=[30,29,45,46,60,100,110,120,125].map((marketCap,i)=>({
    marketCap,mint:"a",pool:"p",unit:"USD",id:String(i),stale:false,
    observedAt:(i+1)*60000,availableAt:(i+1)*60000}));
  expect(evaluateLock(entry,ticks,4*60000).price?.status).toBe("pending");
  expect(evaluateLock(entry,ticks,9*60000)).toMatchObject({
    price:{marketCap:60},afterRecovery:{status:"win",targetAt:540000}});
});
it("keeps incomplete outcomes visible",()=>{
  const r=summarize(["win","stop","unpriced","insufficient","pending"]);
  expect([r.eligible.rate,r.priced.rate,r.resolved.rate]).toEqual([.2,.25,.5]);
  expect(summarize([]).resolved.interval).toBeNull();
  expect(r.resolved.interval?.[0]).toBeCloseTo(.0945,3);
});
