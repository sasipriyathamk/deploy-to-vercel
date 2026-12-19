/** Evidence-based labels for Fresh lifecycle. All times are epoch milliseconds. */
export type EntryEvidence = "verified curve" | "conflict" | "unverified";
export type SurvivalState = "entry conflict" | "entry unverified" | "on curve" | "migration unknown" | "cooling" | "insufficient data" | "stale observation" | "below $5K" | "recovered" | "expansion" | "holding" | "weak";
const CURVE_DEX = new Set(["pumpfun","pump.fun","meteoradbc","launchlab","raydium_launchlab"]);
const CURVE_EXCHANGE = new Set(["pump","meteora_virtual_curve","launchlab","raydium_launchlab"]);
export function entryEvidence(x:{lockAt:number;preAt:number|null;preDex:string|null;preMigrated:boolean;priorPool:boolean;preGmgnAt:number|null;preGmgnExchange:string|null;poolAt:number|null}):EntryEvidence {
 const recent = (at:number|null)=>at!=null && at<=x.lockAt && x.lockAt-at<=15*60_000;
 if(x.priorPool || (x.poolAt!=null && x.poolAt<x.lockAt) || (recent(x.preGmgnAt) && x.preGmgnExchange!=null && !CURVE_EXCHANGE.has(x.preGmgnExchange.toLowerCase())) || (recent(x.preAt) && x.preMigrated)) return "conflict";
 return recent(x.preAt) && x.preDex!=null && CURVE_DEX.has(x.preDex.toLowerCase()) ? "verified curve" : "unverified";
}
export function drawdown(base:number|null,low:number|null,observations:number):number|null {
 return base!=null && base>0 && low!=null && observations>0 ? Math.max(0,100*(1-low/base)) : null;
}
export function classifySurvival(x:{entry:EntryEvidence;graduated:boolean;poolAt:number|null;baseAt:number|null;base:number|null;latestAt:number|null;latest:number|null;n60:number;coverageAt:number|null;low60:number|null;reclaimAt:number|null;now:number}):SurvivalState {
 if(x.entry==="conflict") return "entry conflict";
 if(x.entry==="unverified") return "entry unverified";
 if(x.poolAt==null) return x.graduated?"migration unknown":"on curve";
 if(x.baseAt==null || !x.base || x.latestAt==null || x.latest==null) return "insufficient data";
 if(x.now-x.latestAt>2*3600_000) return "stale observation";
 if(x.latest<5000) return "below $5K";
 if(x.now-x.baseAt<60*60_000) return "cooling";
 if(x.n60<3 || x.coverageAt==null || x.coverageAt-x.baseAt<45*60_000) return "insufficient data";
 const dd=drawdown(x.base,x.low60,x.n60);
 if(dd!=null && dd>=10 && x.reclaimAt!=null && x.latest>=x.base) return "recovered";
 if(dd!=null && dd<10 && x.latest>=1.3*x.base) return "expansion";
 return x.latest>=0.75*x.base?"holding":"weak";
}
