import { expect,it } from "vitest";
import { normalizeResearchOutput } from "@/lib/research/normalize-output";
const good={classification:"mixed",summary:"Evidence is mixed.",observations:[{text:"A claim was received.",sources:["fomo"]}],milestones:"No dated milestone.",gaps:["External verification missing."],nextCheck:"Check linked source."};
it("omits oversized fields without completing or altering unsupported claims",()=>{
  const raw={...good,summary:"A".repeat(400),observations:[...good.observations,{text:"B".repeat(221),sources:["fomo"]}]};
  expect(normalizeResearchOutput(raw,["fomo"])).toMatchObject({summary:"Model summary exceeded the length limit; inspect retained observations.",observations:good.observations,gaps:[...good.gaps,"Additional model observations omitted because they exceeded the output limits."]});
});
it("does not repair fabricated or empty source IDs",()=>{const raw={...good,observations:[{text:"Made up",sources:["fake"]}]};expect(normalizeResearchOutput(raw,["fomo"])).toBe(raw);});
it("does not certify a response when all observations are oversized",()=>{const raw={...good,observations:[{text:"B".repeat(221),sources:["fomo"]}]};expect(normalizeResearchOutput(raw,["fomo"])).toBe(raw);});
it("preserves valid response",()=>expect(normalizeResearchOutput(good,["fomo"])).toEqual(good));
