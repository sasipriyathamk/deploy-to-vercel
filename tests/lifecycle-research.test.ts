import {describe,it,expect} from "vitest";
import {evaluateLifecycle,type Point,type Context} from "../src/lib/lifecycle-research/model";
const time=Date.parse("2027-01-01T12:31:15Z");
const p=(over:Partial<Point>={}):Point=>({at:time,mc:33087,liq:15336,holders:141,buyShare:.581,confidence:75,venue:"pump",bundler:.4475,volume:null,source:"rank",revoked:null,top:null,insiders:null,dev:null,wallets:null,...over});
const x=(over:Partial<Context>={}):Context=>({current:p(),prior:p({at:time-360000,mc:15529,liq:8403,holders:92}),priorPeak:20000,peakHolders:100,priorLow:6448,firstSeen:time-9*3600000,curveSeen:true,lockAt:null,lockMc:null,lockConf:null,...over});
describe("lifecycle research — chronology and source integrity",()=>{
 it("matches the DIABLO breakpoint from contemporaneous features",()=>{const e=evaluateLifecycle(x()).find(e=>e.model==="breakout");expect(e?.mc).toBe(33087);expect(e?.hypothetical).toBe(true);expect(e?.score).toBeGreaterThan(70);});
 it("cannot infer an entry from future, stale, missing or cross-venue evidence",()=>{for(const c of [x({prior:p({at:time+1000})}),x({prior:p({at:time-660000})}),x({current:p({holders:null})}),x({current:p({venue:"pump_amm"})}),x({current:p({liq:8499})})])expect(evaluateLifecycle(c).some(e=>e.model==="breakout")).toBe(false);});
 it("labels revival rather than a trade",()=>{const e=evaluateLifecycle(x({current:p({mc:16056,liq:8678,holders:95,confidence:68}),prior:p({at:time-360000,mc:9000,liq:5000,holders:50})})).find(e=>e.model==="revival");expect(e?.hypothetical).toBe(false);});
 it("records migration separately",()=>{expect(evaluateLifecycle(x({current:p({venue:"pump_amm",mc:97875})})).find(e=>e.model==="migration")?.hypothetical).toBe(false);});
 it("checks a confirmed lock without creating an alert",()=>{const e=evaluateLifecycle(x({current:p({source:"direct",mc:92619,liq:26135,buyShare:278/439,volume:19045,confidence:90}),lockAt:time-1000,lockMc:94737,lockConf:90})).find(e=>e.model==="lock-review");expect(e?.mc).toBe(92619);});
 it("does not chase a rebound above the model band",()=>{expect(evaluateLifecycle(x({current:p({mc:50000}),prior:p({at:time-360000,mc:30000}),priorPeak:60000})).some(e=>e.model==="recovery")).toBe(false);});
});
