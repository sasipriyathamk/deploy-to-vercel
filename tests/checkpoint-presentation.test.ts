import {expect,it} from "vitest";
import {checkpointDisplay,storedMarketClockDisplay} from "@/lib/ui/checkpoint-evidence";
const anchor=Date.parse("2027-01-01T00:00:00Z"),now=anchor+3600000,iso=(n:number)=>new Date(n).toISOString();
it("does not infer nominal measurements or gains from missing or invalid evidence",()=>{
 const x=checkpointDisplay({t5:{state:"late",anchorAt:iso(anchor),targetAt:iso(anchor+300000),observedAt:iso(anchor+420000),recordedAt:iso(anchor+430000),basis:"mcap",sourceVerified:true,gainPct:32},t15:{state:"duplicate",anchorAt:iso(anchor),targetAt:iso(anchor+900000),observedAt:iso(anchor+420000),recordedAt:iso(anchor+980000),sourceVerified:true,basis:"mcap",gainPct:32}},now);
 expect(x[1]).toMatchObject({stage:"t5",state:"late",verified:true,gainPct:32,delayMs:120000});
 expect(x[2]).toMatchObject({state:"duplicate",verified:false,gainPct:null});
 expect(x[3]).toMatchObject({state:"unknown",observedAt:null,gainPct:null});
 const invalid=checkpointDisplay({t5:{state:"observed",anchorAt:iso(anchor),targetAt:iso(anchor+300000),observedAt:iso(now+1),recordedAt:iso(now),sourceVerified:true,basis:"price",gainPct:100}},now);
 expect(invalid[1]).toMatchObject({verified:false,observedAt:null,gainPct:null});
});
it("separates true canonical cap, receipt clock and dated lock gain from legacy unknown",()=>{
 const receipt={v:1,mint:"m",baseMint:"m",scope:"pool",pool:"p",source:"dexscreener",observedAt:anchor,receivedAt:anchor,clockKind:"provider_received",status:"valid",capOrigin:"dexscreener.marketCap",fields:{price:1,mc:20000,liq:9000,volH1:null,changeH1:null}};
 const x=storedMarketClockDisplay({mint:"m",receipt,firstReceived:iso(anchor),gainAt:iso(anchor+2000),gainBasis:"price",gainPct:12},now);
 expect(x.receipt).toMatchObject({trueMcap:20000,freshness:"older"});
 expect(x.lockGain).toMatchObject({state:"dated_stored_basis",gainPct:12,basis:"price"});
 expect(storedMarketClockDisplay({mint:"m",receipt:{...receipt,capOrigin:"dexscreener.fdv"},gainPct:22},now)).toMatchObject({receipt:{trueMcap:null},lockGain:{state:"unknown",gainPct:null}});
 expect(storedMarketClockDisplay({mint:"m",receipt:{...receipt,baseMint:"another"}},now).receipt).toBeNull();
});
