import type {ResearchObservation} from "./research-desk";

export type DisplayMarketFields={mcap:number|null;priceAt:number|null;basis:"lock"|"intel"|"seen"|null;baseMcap:number|null;lock:{at:number}|null;intel:{at:number}|null;seenAt:number|null};
const goodClock=(n:number|null|undefined,now:number):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>0&&n<=now;
const positive=(n:number|null|undefined):n is number=>typeof n==="number"&&Number.isFinite(n)&&n>0;
/** Presentation only. Independent receipt equality is corroboration, never a claim the headline was sourced from the receipt. */
export function marketEvidenceDisplay(token:DisplayMarketFields,research:ResearchObservation|null,now:number){
 const clock=goodClock(token.priceAt,now)?token.priceAt:null,cap=positive(token.mcap)?token.mcap:null;
 const state=cap===null?"Missing cap":clock===null?"Unverified price clock":now-clock<=15*60000?"Recent stored cap":now-clock<=60*60000?"Older stored cap":"Stale stored cap";
 const quote=research?.quote??null;
 const direct=quote&&goodClock(quote.observed,now)&&goodClock(quote.received,now)&&quote.observed<=quote.received&&positive(quote.mc)?quote:null;
 const receiptMatch=direct!==null&&clock===direct.observed&&cap===direct.mc;
 const basis=token.basis==="lock"?"Frozen lock":token.basis==="intel"?"Intel entry":token.basis==="seen"?"First-seen cap":"Unknown";
 const anchor=token.basis==="lock"?token.lock?.at:token.basis==="intel"?token.intel?.at:token.basis==="seen"?token.seenAt:null;
 return {state,cap,clock,basis,base:positive(token.baseMcap)?token.baseMcap:null,basisEventAt:goodClock(anchor,now)?anchor:null,direct,receiptMatch,
  comparison:direct===null?"No verified direct receipt available; source lineage unknown.":receiptMatch?"Independent direct receipt matches displayed cap and price clock; stored headline lineage is not attested.":"Independent direct receipt differs from the displayed cap or price clock; do not treat as the same observation.",
  receiptAvailability:research===null?"Receipt read unavailable":research.quarantineCapped?"Quarantine sample capped; comparison withheld":research.comparisonIssue??(direct?"Direct receipt available":"Missing or unverified receipt")};
}
