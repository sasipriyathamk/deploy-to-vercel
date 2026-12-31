import {asDate,asJson,asNumber} from "@/lib/db/rows";
import {validMarketReceipt,trueMarketCap} from "@/lib/logic/market-receipt.mjs";
const stages=["t0","t5","t15","t60"] as const;
const states=["baseline","observed","late","missed","unknown","duplicate","early"] as const;
function dated(value:unknown,now:number,future=false){const n=asDate(value)?.getTime()??null;return n!==null&&n>0&&Number.isFinite(n)&&(future||n<=now)?n:null;}
const basis=(value:unknown)=>value==="price"||value==="mcap"?value:null;
export function checkpointDisplay(value:unknown,now=Date.now()){
 const raw=asJson<Record<string,unknown>>(value);
 return stages.map(stage=>{const r=raw?.[stage] as Record<string,unknown>|undefined;
  const anchorAt=dated(r?.anchorAt,now),targetAt=dated(r?.targetAt,now,true),observedAt=dated(r?.observedAt,now),recordedAt=dated(r?.recordedAt,now);
  const state=states.includes(r?.state as typeof states[number])?r!.state as typeof states[number]:"unknown";
  const chronological=anchorAt!==null&&targetAt!==null&&observedAt!==null&&recordedAt!==null&&observedAt<=recordedAt&&targetAt===anchorAt+({t0:0,t5:5,t15:15,t60:60}[stage])*60000;
  const actual=chronological&&(state==="baseline"&&stage==="t0"||state==="observed"&&observedAt===targetAt||state==="late"&&observedAt>targetAt);
  const verified=r?.sourceVerified===true&&actual&&basis(r?.basis)!==null;
  return {stage,state:r?state:"unknown",anchorAt,targetAt,observedAt,recordedAt,basis:basis(r?.basis),verified,gainPct:verified&&stage!=="t0"&&typeof r?.gainPct==="number"&&Number.isFinite(r.gainPct)?r.gainPct:null,delayMs:verified?observedAt!-targetAt!:null};
 });
}
export function storedMarketClockDisplay(input:{mint:string;receipt?:unknown;entryReceipt?:unknown;checkpoints?:unknown;firstReceived?:unknown;firstQuote?:unknown;gainAt?:unknown;gainBasis?:unknown;gainPct?:unknown;peakPriceAt?:unknown;peakMcapAt?:unknown;currentReceiptAt?:unknown},now=Date.now()){
 const receipt=asJson<import("@/lib/logic/market-receipt.mjs").MarketReceipt>(input.receipt),entry=asJson<import("@/lib/logic/market-receipt.mjs").MarketReceipt>(input.entryReceipt);
 const r=receipt&&validMarketReceipt(receipt,input.mint,now,Infinity)?receipt:null,e=entry&&validMarketReceipt(entry,input.mint,now,Infinity)?entry:null;
 const at=dated(input.gainAt,now),b=basis(input.gainBasis),g=asNumber(input.gainPct);
 return {receipt:r?{...r,trueMcap:trueMarketCap(r),freshness:now-r.observedAt<=300000?"recent":"older"}:null,entryReceipt:e?{...e,trueMcap:trueMarketCap(e)}:null,
  firstReceivedAt:dated(input.firstReceived,now),firstQuoteAt:dated(input.firstQuote,now),checkpoints:checkpointDisplay(input.checkpoints,now),
  lockGain:{state:at!==null&&b!==null&&g!==null?"dated_stored_basis":"unknown",at,basis:b,gainPct:at!==null&&b!==null?g:null},peakPriceAt:dated(input.peakPriceAt,now),peakMcapAt:dated(input.peakMcapAt,now),currentReceiptAt:dated(input.currentReceiptAt,now)};
}
