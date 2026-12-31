import {validMarketReceipt,trueMarketCap} from "../../lib/logic/market-receipt.mjs";
// A numeric output never grants eligibility or substitutes for a risk estimate.
export function shadow2h({entryMc, lockConfidence, lockLiquidity, verified, conflict}) {
  if (!Number.isFinite(entryMc) || entryMc < 11000 || entryMc > 600000 ||
      !Number.isInteger(lockConfidence) || lockConfidence < 81 || lockConfidence > 93)
    return {score:null, status:"outside training domain"};
  const z = -1.5608662192224398 + 0.31074574864441257 * (lockConfidence - 83)/3
    - 0.2512424131313809 * Math.log2(entryMc/30000);
  const score = 100/(1+Math.exp(-z));
  const status = verified !== true || conflict !== false || !Number.isFinite(lockLiquidity) || lockLiquidity < 0
    ? "unverified" : lockLiquidity < 8500 ? "below liquidity floor" : "research only";
  return {score, status};
}

const bounded = x => Number.isFinite(x) && x >= 0 && x <= 100 ? x : null;
export function evaluate(row, now) {
  const {mint,at,cap,conf,liq,receipt:r,gmgnAt} = row;
  const dated = Number.isSafeInteger(at) && at > 0 && at <= now;
  const matched = dated && validMarketReceipt(r,mint,at) && cap != null &&
    trueMarketCap(r) === cap && r.fields.liq === liq;
  const model = shadow2h({entryMc:cap, lockConfidence:conf, lockLiquidity:liq,
    verified:matched, conflict:row.flagged});
  const issue = !dated ? "Invalid lock time" : row.flagged !== false ? "Audit flag or unknown" :
    row.relock !== false ? "Repeat or unknown lock" : row.holdersUnverified !== false ? "Holders unverified" :
    model.status === "outside training domain" ? "Outside model range" :
    liq == null ? "Liquidity missing" : liq < 8500 ? "Below $8,500" :
    !matched ? "Entry quote unverified" : null;
  const timely = dated && Number.isSafeInteger(gmgnAt) && gmgnAt <= at && at-gmgnAt <= 900000;
  const factors = [row.safety,row.momentum,row.flow].map(x=>timely ? bounded(x) : null);
  const count = factors.filter(x=>x!==null).length;
  const catalyst = !issue && count===3 ? Math.round((factors[0]+factors[1]+factors[2])/3) : null;
  return {mint,symbol:row.symbol,at,cap,conf,liq,issue,factors,count,catalyst,
    opportunity:issue ? null : model.score,
    volume:matched && r.fields.volH1>=0 ? r.fields.volH1 : null,
    change:matched ? r.fields.changeH1 : null,
    source:matched ? r.source : null, quoteAt:matched ? r.observedAt : null,
    gmgnAt:timely ? gmgnAt : null};
}
