import {describe,it,expect} from "vitest";
import {marketEvidenceDisplay,type DisplayMarketFields} from "../src/lib/ui/market-evidence-display";
import type {ResearchObservation} from "../src/lib/ui/research-desk";
const now=Date.parse("2026-12-31T15:30Z"),at=now-120000;
const token:DisplayMarketFields={mcap:20000,priceAt:at,basis:"lock",baseMcap:12000,lock:{at:now-3600000},intel:null,seenAt:now-7200000};
const observation={quote:{mc:20000,observed:at,received:at+500,source:"dexscreener",dex:"raydium",pool:"2".repeat(32),price:0.001,liq:9000,vol60:3000},quarantineCapped:false,comparisonIssue:null} as ResearchObservation;
describe("market display provenance",()=>{
 it("keeps equal independent receipt corroboration distinct from persisted headline provenance",()=>{
  const x=marketEvidenceDisplay(token,observation,now);expect(x).toMatchObject({state:"Recent stored cap",receiptMatch:true,basis:"Frozen lock",base:12000,basisEventAt:token.lock!.at});expect(x.comparison).toContain("lineage is not attested");
  const other=marketEvidenceDisplay({...token,priceAt:at+1000,mcap:21000},observation,now);expect(other.receiptMatch).toBe(false);expect(other.comparison).toContain("differs");
 });
 it("does not mark stale/future/missing clocks or missing baselines fresh, including capped quarantine",()=>{
  expect(marketEvidenceDisplay({...token,priceAt:now-7200000},null,now)).toMatchObject({state:"Stale stored cap",direct:null,receiptAvailability:"Receipt read unavailable"});
  expect(marketEvidenceDisplay({...token,priceAt:now+1},observation,now)).toMatchObject({state:"Unverified price clock",clock:null,receiptMatch:false});
  expect(marketEvidenceDisplay({...token,mcap:null,baseMcap:null,basis:null},null,now)).toMatchObject({state:"Missing cap",cap:null,base:null,basis:"Unknown",basisEventAt:null});
  expect(marketEvidenceDisplay(token,{...observation,quote:null,quarantineCapped:true},now)).toMatchObject({direct:null,receiptAvailability:"Quarantine sample capped; comparison withheld"});
 });
});
