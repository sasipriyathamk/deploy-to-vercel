import {eligible} from "./signal-quality.mjs";
export function recall(prior,at) {
  const [n,mean,last]=prior || [];
  const count=eligible(last,at-1) && Number.isSafeInteger(n) ? n : 0;
  return {book:"A",verifiedMints:count,meanUsd:count>=20 && Number.isFinite(mean) ? mean : null,
    label:count<20?"Insufficient sample":"Descriptive only"};
}
