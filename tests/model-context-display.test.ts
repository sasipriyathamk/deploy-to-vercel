import {describe,it,expect} from "vitest";
import {freshV2,timelySetup} from "../src/lib/ui/model-context-pure";
import type {ModelContext} from "../src/lib/ui/model-context";
describe("model card timestamp semantics",()=>{
 const now=Date.parse("2027-01-01T20:00:00Z");
 it("uses quote clock, not evaluation clock; rejects missing/future timestamps",()=>{
  expect(freshV2(new Date(now-20*60000).toISOString(),now)).toBe(true);
  expect(freshV2(new Date(now-20*60000-1).toISOString(),now)).toBe(false);
  expect(freshV2(null,now)).toBe(false);
  expect(freshV2(new Date(now+1).toISOString(),now)).toBe(false);
 });
 it("never labels delayed or replay-only research as timely",()=>{
 const c={setup_at:new Date(now).toISOString(),setup_journal_at:new Date(now+15*60000).toISOString()} as ModelContext;
 expect(timelySetup(c)).toBe(true);
 expect(timelySetup({...c,setup_journal_at:new Date(now+15*60000+1).toISOString()})).toBe(false);
 expect(timelySetup({...c,setup_journal_at:null})).toBe(false);
 expect(timelySetup({...c,setup_journal_at:new Date(now-1).toISOString()})).toBe(false);
 });
});
