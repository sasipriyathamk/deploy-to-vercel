// Canonical compact receipt. Provider reads without an event clock use actual receipt time,
// explicitly labelled provider_received, not a chain execution timestamp.
/** @typedef {{v:1,mint:string,baseMint:string,pool:string|null,scope:"pool"|"token",source:string,observedAt:number,receivedAt:number,clockKind:"provider_received"|"provider_observed",status:"valid",capOrigin:string|null,fields:{price:number|null,mc:number|null,liq:number|null,volH1:number|null,changeH1:number|null}}} MarketReceipt */
const positive=v=>typeof v==="number"&&Number.isFinite(v)&&v>0?v:null;
const nonnegative=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
const finite=v=>typeof v==="number"&&Number.isFinite(v)?v:null;
export function receiptClock(r){return r&&Number.isSafeInteger(r.observedAt)&&r.observedAt>0?r.observedAt:null;}
export function validMarketReceipt(r,mint,now=Date.now(),maxAgeMs=300000){
 return !!r&&r.v===1&&r.status==="valid"&&typeof mint==="string"&&mint.length>0&&mint.length<=128&&r.mint===mint&&r.baseMint===mint&&
  ["pool","token"].includes(r.scope)&&(r.scope==="pool"?typeof r.pool==="string"&&r.pool.length>0&&r.pool.length<=128:r.pool===null)&&
  typeof r.source==="string"&&r.source.length>0&&r.source.length<=64&&(r.capOrigin===null||typeof r.capOrigin==="string"&&r.capOrigin.length<=64)&&["provider_received","provider_observed"].includes(r.clockKind)&&
  receiptClock(r)!==null&&Number.isSafeInteger(r.receivedAt)&&r.observedAt<=r.receivedAt&&(r.clockKind!=="provider_received"||r.observedAt===r.receivedAt)&&r.receivedAt<=now&&now-r.observedAt<=maxAgeMs&&
  !!r.fields&&new TextEncoder().encode(JSON.stringify(r)).byteLength<=1024&&["price","mc","liq","volH1","changeH1"].every(k=>r.fields[k]===null||typeof r.fields[k]==="number"&&Number.isFinite(r.fields[k]))&&
  (r.fields.price===null||r.fields.price>0)&&(r.fields.mc===null||r.fields.mc>0)&&(r.fields.liq===null||r.fields.liq>=0);
}
/** Build from one actual source response, never from an already merged display snapshot. */
/** @param {{mint:string,baseMint:string,pool?:string|null,scope?:"pool"|"token",source:string,observedAt:number,receivedAt:number,clockKind?:"provider_received"|"provider_observed",capOrigin?:string|null,price?:number|null,mc?:number|null,liq?:number|null,volH1?:number|null,changeH1?:number|null}} input */
export function marketReceipt({mint,baseMint,pool=null,scope="pool",source,observedAt,receivedAt,clockKind="provider_received",capOrigin=null,price,mc,liq,volH1,changeH1}){
 /** @type {MarketReceipt} */
 const r={v:1,mint,baseMint,pool,scope,source,observedAt,receivedAt,clockKind,status:"valid",capOrigin,fields:{price:positive(price),mc:positive(mc),liq:nonnegative(liq),volH1:nonnegative(volH1),changeH1:finite(changeH1)}};
 return validMarketReceipt(r,mint,Date.now(),Infinity)?r:null;
}
// A legacy source row is not retroactively re-certified. Validate any new receipt
// against the exact snapshot values used for the current decision.
export function marketReceiptPatch(snap,mint,now=Date.now()){
 const r=snap?.marketReceipt;
 if(!validMarketReceipt(r,mint,now)||r.fields.price!==(snap.priceUsd??null)||(r.fields.price!==null&&Date.parse(snap.priceObservedAt===undefined?snap.observedAt??"":snap.priceObservedAt??"")!==r.observedAt)||r.fields.mc!==(snap.mcapUsd??null)||r.fields.liq!==(snap.liqUsd??null))return {marketReceipt:null,mcapAt:null};
 return {marketReceipt:r,mcapAt:trueMarketCap(r)===null?null:new Date(r.observedAt)};
}
export function trueMarketCap(r){return typeof r?.capOrigin==="string"&&r.capOrigin.endsWith(".marketCap")?positive(r.fields?.mc):null;}

/** @param {import("./funnel").MarketSnapshot} snap @param {string} mint @param {"pool"|"token"} scope */
export function stampSnapshotReceipt(snap,mint,scope,observedAt=Date.now(),receivedAt=observedAt){
 if(!Number.isSafeInteger(observedAt)||observedAt<=0||!Number.isSafeInteger(receivedAt)||receivedAt<observedAt||receivedAt>Date.now())return {...snap,marketReceipt:null};
 const r=marketReceipt({mint,baseMint:snap.baseMint??"",pool:scope==="pool"?snap.poolAddress??null:null,scope,source:snap.source,observedAt,receivedAt,capOrigin:snap.capOrigin??null,price:snap.priceUsd,mc:snap.mcapUsd,liq:snap.liqUsd,volH1:snap.volH1,changeH1:snap.priceChangeH1??null});
 return {...snap,marketReceipt:r,observedAt:new Date(observedAt).toISOString(),priceObservedAt:(snap.priceUsd??0)>0?new Date(observedAt).toISOString():null};
}
