import {describe,it,expect} from "vitest";
import {buildBriefTimeline,receiptTiming,reviewFreshness,lifecycleEvidence} from "../src/lib/ui/research-brief";
import type {ThesisReceipt} from "../src/lib/research/qualitative";
const thesis=(publishedAt:number,receivedAt:number,receiptKind:ThesisReceipt["receiptKind"]):ThesisReceipt=>({id:String(receivedAt),handle:"sample",text:"project claim",publishedAt,receivedAt,receiptKind,likes:null});
describe("research brief timestamps",()=>{
  it("does not count a publication as a pre-lock archive receipt",()=>{
    const t=receiptTiming([thesis(100,300,"archive"),thesis(90,150,"cache")],200,400);
    expect(t.lockMessage).toContain("2 published · 0 archived receipts · 1 cache/report receipts");
    expect(t.milestoneMessage).toContain("2 published · 1 archived receipts");
  });
  it("sorts the timeline and excludes missing or pre-lock milestones",()=>{
    const rows=buildBriefTimeline({firstWallet:null,lockAt:200,lockMc:12000,hit2xAt:100,peakAt:0,peakMc:90000,theses:[thesis(150,300,"archive")]});
    expect(rows.map(x=>x.id)).toEqual(["published","lock","receipt"]);
  });
  it("flags evidence newer than the AI cutoff, including cache updates",()=>{
    expect(reviewFreshness(new Date(2000).toISOString(),true,[3000]).message).toContain("Newer evidence receipt");
    expect(reviewFreshness(new Date(2000).toISOString(),true,[1000]).message).toContain("No newer");
    expect(reviewFreshness(null,false,[]).message).toContain("No AI interpretation");
  });
});

it("separates recent publication from post-transition archived receipts and ignores future timestamps",()=>{
  const h=3600000, now=30*h;
  const d=lifecycleEvidence([thesis(now-h,now-h/2,"archive"),thesis(now-7*h,now-h,"archive"),thesis(now-2*h,now-h,"cache"),thesis(now+h,now+h,"archive")],now,[{kind:"recovery",at:new Date(now-2*h).toISOString()},{kind:"dead",at:new Date(now+h).toISOString()}]);
  expect(d.recent).toEqual({posts:2,authors:1});
  expect(d.previous.posts).toBe(1);expect(d.recentReceipts).toBe(2);expect(d.afterEvent).toBe(2);expect(d.last?.kind).toBe("recovery");
});
