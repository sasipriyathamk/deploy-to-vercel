import { expect,it } from "vitest";
import {orderPriceTargets,type PriceTarget} from "@/lib/live/price-order";
const now=Date.UTC(2026,11,22);
const t=(mint:string,patch:Partial<PriceTarget>={}):PriceTarget=>({mint,lockedAt:null,radarAt:null,anchorAt:new Date(now-7200000),lastPricedAt:null,lastMcap:10000,...patch});
it("keeps all active current targets and reserves rotating dead-token recovery capacity",()=>{
 const dead=Array.from({length:100},(_,i)=>t("dead"+i,{lastMcap:1000}));
 const active=Array.from({length:30},(_,i)=>t("active"+i));
 const locked=t("locked-loss",{lockedAt:new Date(now-3600000),lastMcap:1000});
 const unknown=t("unknown",{lastMcap:null});
 const out=orderPriceTargets([...dead,...active,locked,unknown],now,168);
 expect(new Set(out).size).toBe(132);
 expect(out.slice(0,30).filter(x=>x.mint.startsWith("dead")).length).toBeLessThanOrEqual(4);
 expect(out.slice(0,30).some(x=>x.mint.startsWith("dead"))).toBe(true);
 expect(out.slice(0,30).some(x=>x.mint==="locked-loss")).toBe(true);
});
it("bounds older radar work to 30 targets without dropping active work",()=>{
 const old=Array.from({length:100},(_,i)=>t("old"+i,{radarAt:new Date(now-10*86400000)}));
 const active=t("active");
 const out=orderPriceTargets([...old,active],now,168);
 expect(out.length).toBe(31);expect(out.includes(active)).toBe(true);
});
