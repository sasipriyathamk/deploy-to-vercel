import { describe, it, expect } from "vitest";
import { assessEntry,type Receipt } from "../src/lib/buyer-quality/prospective";
const lock={mint:"m",at:3600000,marketCap:20000,confidence:81};
const base=(over:Partial<Receipt>={}):Receipt=>({id:"a",source:"rank",at:lock.at-60000,receivedAt:lock.at-50000,
  holders:100,smart:10,buy:.6,swaps:100,bots:.1,bundlers:.1,top10:.2,...over});
describe("prospective BQ",()=>{
 it("keeps a numeric partial with explicit denominator when baseline absent",()=>{
  const r=assessEntry(lock,[base()]);
  expect(r.score).toBeNull();expect(r.partialScore).not.toBeNull();expect(r.partialMax).toBe(40);
  expect(r.bqSourcesCount).toBe(1);expect(r.bqTiming).toBe("pre_lock");
 });
 it("complete score from one coherent source, not requiring all 3",()=>{
  const r=assessEntry(lock,[base(),base({id:"b",at:lock.at-31*60000,receivedAt:lock.at-30*60000,holders:80})]);
  expect(r.score).not.toBeNull();expect(r.partialMax).toBe(60);expect(r.bqCompleteness).toBe("complete");
 });
 it("does not combine incompatible providers or choose highest points",()=>{
  const r=assessEntry(lock,[base({bots:null,bundlers:null,top10:null}),base({id:"i",source:"info",buy:null,swaps:null})]);
  expect(r.partialMax).toBe(30);expect(r.bqSourcesCount).toBe(2);expect(r.score).toBeNull();
 });
 it("at lock receipts are not pre-lock scores",()=>{
  const r=assessEntry(lock,[base({receivedAt:lock.at+1000})]);
  expect(r.bqTiming).toBe("at_lock");expect(r.partialScore).toBeNull();expect(r.atLock?.partialScore).not.toBeNull();
 });
 it("strictly excludes equality and late receipts from pre-lock",()=>{
  expect(assessEntry(lock,[base({receivedAt:lock.at})]).bqTiming).toBe("at_lock");
  expect(assessEntry(lock,[base({receivedAt:lock.at+3001})]).bqTiming).toBe("missing");
 });
 it("does not impute invalid fields or count stale sources",()=>{
  const r=assessEntry(lock,[base({at:lock.at-20*60000,receivedAt:lock.at-19*60000})]);
  expect(r.bqTiming).toBe("missing");expect(r.bqMissReason).toBe("stale_receipt");
 });
 it("rejects conflicting same-time observations",()=>{
  const r=assessEntry(lock,[base(),base({id:"b",buy:.4})]);
  expect(r.bqMissReason).toBe("conflicting_receipts");
 });
 it("no missing-to-zero and explicit no-receipt reason",()=>{
  const r=assessEntry(lock,[]);expect(r.partialScore).toBeNull();expect(r.bqSourcesCount).toBe(0);
  expect(r.bqMissReason).toBe("no_timely_receipt");
 });
});
