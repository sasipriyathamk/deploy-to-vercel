import {describe,expect,it} from "vitest";
import { basisClocks, checkpointObservation, postAnchorQuote } from "@/lib/logic/observation-clock";
import type { MarketSnapshot } from "@/lib/logic/funnel";
const anchor = new Date("2026-12-31T12:00:00Z"), at=(m:number)=>new Date(+anchor+m*60_000);
const snap=(m:number, extra:Partial<MarketSnapshot>={})=>({priceUsd:2,mcapUsd:200,observedAt:at(m).toISOString(),...extra}) as MarketSnapshot;
const stage=(name:"t0"|"t5"|"t15"|"t60", observation:number, now:number, prior?:ReturnType<typeof checkpointObservation>["receipts"])=>checkpointObservation({stage:name,snap:snap(observation),now:at(now),anchorAt:anchor,anchorPrice:1,anchorMcap:100,prior});
describe("evidence clocks",()=>{
 it("does not relabel T0 as T5/T15 even when delayed pipeline executes all at once",()=>{
  const t0=stage("t0",-1,0);
  const t5=stage("t5",-1,0.1,t0.receipts);
  const t15=stage("t15",-1,0.2,t5.receipts);
  expect([t5.receipt.state,t15.receipt.state]).toEqual(["duplicate","duplicate"]);
  expect([t5.gain,t15.gain]).toEqual([null,null]);
 });
 it("admits genuine distinct nominal and late checkpoint readings",()=>{
  const t0=stage("t0",-1,0), t5=stage("t5",5,5.05,t0.receipts), t15=stage("t15",17,18,t5.receipts);
  expect([t5.receipt.state,t15.receipt.state,t5.gain,t15.gain]).toEqual(["observed","late",100,100]);
  expect(t15.receipt.observedAt).toBe(at(17).toISOString());
 });
 it("flags before-target observations as early or missed, not successful",()=>{
  expect(stage("t15",4,5).receipt.state).toBe("early");
  expect(stage("t15",4,16).receipt.state).toBe("missed");
  expect(stage("t15",4,16).gain).toBeNull();
 });
 it("separates price from MC clock; explicit missing price clock does not borrow MC clock",()=>{
  const a=snap(5,{priceObservedAt:null});
  expect(basisClocks(a,at(6)).priceAt).toBeNull();
  expect(postAnchorQuote(a,anchor,at(6))).toMatchObject({price:null,mcap:200,mcapAt:at(5)});
 });
 it("pre-entry, equal-entry, future and invalid clocks cannot qualify for gains",()=>{
  for(const m of [-1,0,9]) expect(postAnchorQuote(snap(m),anchor,at(5))).toMatchObject({price:null,mcap:null});
  expect(postAnchorQuote(snap(4,{observedAt:"bad"}),anchor,at(5))).toMatchObject({price:null,mcap:null});
 });
 it("price-anchored checkpoint abstains instead of switching to MC when price clock missing",()=>{
  const q=checkpointObservation({stage:"t5",snap:snap(5,{priceObservedAt:null}),now:at(6),anchorAt:anchor,anchorPrice:1,anchorMcap:100});
  expect(q.receipt.state).toBe("unknown");expect(q.gain).toBeNull();
 });
 it("future or missing quote yields unknown",()=>{
  expect(stage("t5",8,5).receipt.state).toBe("unknown");
 });
 it("retains original accepted receipt, dedupes repeated stage",()=>{
  const first=stage("t5",5,5.1), repeated=stage("t5",6,6.1,first.receipts);
  expect(repeated.gain).toBeNull();expect(repeated.receipts.t5).toEqual(first.receipts.t5);
 });
});
