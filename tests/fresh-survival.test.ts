import { describe,expect,it } from "vitest";
import { classifySurvival,entryEvidence,drawdown } from "../src/lib/ui/fresh-survival-logic";
const t=Date.UTC(2026,11,19,10),m=60000;
const entry={lockAt:t,preAt:t-m,preDex:"pumpfun",preMigrated:false,priorPool:false,preGmgnAt:null,preGmgnExchange:null,poolAt:t+m};
const state={entry:"verified curve" as const,graduated:true,poolAt:t+m,baseAt:t+2*m,base:16000,latestAt:t+130*m,latest:18000,n60:8,coverageAt:t+59*m,low60:1600,reclaimAt:t+120*m,now:t+135*m};
describe("Fresh survival evidence",()=>{
 it("refuses stale curve evidence and catches pre-lock pools and contradictory GMGN",()=>{expect(entryEvidence(entry)).toBe("verified curve");expect(entryEvidence({...entry,preAt:t-16*m})).toBe("unverified");expect(entryEvidence({...entry,poolAt:t-m})).toBe("conflict");expect(entryEvidence({...entry,preGmgnAt:t-m,preGmgnExchange:"pump_amm"})).toBe("conflict")});
 it("reports a missing cooling window as unknown, not zero",()=>{expect(drawdown(16000,16000,0)).toBeNull();expect(drawdown(16000,1600,4)).toBeCloseTo(90);expect(classifySurvival({...state,n60:0})).toBe("insufficient data")});
 it("allows a deep trough to recover and does not consider below-five irreversible",()=>{expect(classifySurvival(state)).toBe("recovered");expect(classifySurvival({...state,latest:1600})).toBe("below $5K");expect(classifySurvival({...state,latest:12000})).toBe("holding")});
 it("does not mistake stale or incomplete data for survival",()=>{expect(classifySurvival({...state,now:t+300*m})).toBe("stale observation");expect(classifySurvival({...state,now:t+30*m,latestAt:t+20*m})).toBe("cooling");expect(classifySurvival({...state,entry:"conflict"})).toBe("entry conflict")});
});
