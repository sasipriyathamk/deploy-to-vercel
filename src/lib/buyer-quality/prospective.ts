// v4 is an independent prospective measurement, never a confidence or lock input.
import { buyerQuality, type RankReading } from "./score";
export const prospectiveRevision = "bq-prospective-v4";
export const preLockConfidence = 70;
export const nearLockReceiptMs = 3000;
const minute=60_000;
export const receiptSources = ["rank","info","watch"] as const;
export type Receipt = RankReading & {id:string;source:string;receivedAt:number};
export type Entry = {mint:string;at:number;marketCap:number|null;confidence:number|null};

export function assessEntry(lock:Entry, receipts:readonly Receipt[]) {
  const valid=receipts.filter(r=>receiptSources.some(s=>s===r.source) && r.id &&
    Number.isFinite(r.at) && Number.isFinite(r.receivedAt) &&
    r.at<=r.receivedAt && r.at>=lock.at-50*minute);
  function assess(cutoff:number, strict=false) {
    const sources=receiptSources.map(source=>{
      const rows=valid.filter(r=>r.source===source && (strict?r.receivedAt<cutoff:r.receivedAt<=cutoff) && r.at<=cutoff)
        .sort((a,b)=>b.at-a.at||a.receivedAt-b.receivedAt||a.id.localeCompare(b.id));
      const q=buyerQuality(rows,cutoff,15);
      const conflict=!!q && rows.some(r=>{
        const chosen=r.at===q.current.at?q.current:r.at===q.prior?.at?q.prior:null;
        return chosen && (["holders","smart","buy","swaps","bots","bundlers","top10"] as const).some(k=>r[k]!==chosen[k]);
      });
      const usable=q && !q.stale && !conflict ? q : null;
      return {source,quality:usable,reason:!q?"no_timely_receipt":q.stale?"stale_receipt":conflict?"conflicting_receipts":
        q.coverage===0?"no_valid_factors":q.coverage===6?"complete":!q.prior?"no_30m_baseline":"incomplete_factors",
        receipts:rows.filter(r=>r.at===q?.current.at||r.at===q?.prior?.at)};
    });
    // One coherent provider series, never fuse incompatible snapshots or choose highest score.
    const ranked=sources.filter(s=>s.quality && s.quality.coverage>0)
      .sort((a,b)=>b.quality!.coverage-a.quality!.coverage||b.quality!.at-a.quality!.at);
    const chosen=ranked[0];
    const quality=chosen?.quality;
    const known=quality?.factors.filter(f=>f.points!=null)??[];
    const partial=known.length?known.reduce((n,f)=>n+(f.points??0),0):null;
    return {source:chosen?.source??null,score:quality?.score??null,
      partialScore:partial,partialMax:known.length*10,factorCount:known.length,
      missingFactors:quality?.factors.filter(f=>f.points==null).map(f=>f.label)??[],
      sourcesCount:sources.filter(s=>s.quality&&s.quality.coverage>0).length,
      sources:sources.map(({source,quality,reason,receipts})=>({source,reason,coverage:quality?.coverage??0,receipts})),
      chosenEvidence:chosen?.receipts??[]};
  }
  const pre=assess(lock.at,true);
  // A receipt after lock is NOT pre-lock data, even if provider observation was earlier.
  const near=assess(lock.at+nearLockReceiptMs);
  const atLock=near.partialScore!==null && near.chosenEvidence.some(r=>r.receivedAt>=lock.at)
    ? near : null;
  const timing=pre.partialScore!==null?"pre_lock":atLock?"at_lock":"missing";
  const chosen=timing==="at_lock"?near:pre;
  const reasons=pre.sources.map(s=>s.reason);
  // Explain every missing COMPLETE pre-lock score even when a partial or at-lock result exists.
  const missReason=pre.score!==null?null:pre.source
    ? pre.sources.find(s=>s.source===pre.source)?.reason??"incomplete_factors"
    : reasons.includes("conflicting_receipts")?"conflicting_receipts":
    reasons.includes("stale_receipt")?"stale_receipt":
    reasons.includes("no_valid_factors")?"no_valid_factors":"no_timely_receipt";
  return {revision:prospectiveRevision,lock,bqTiming:timing,bqSourcesCount:chosen.sourcesCount,
    bqCompleteness:chosen.factorCount===6?"complete":chosen.factorCount>0?"partial":"missing",
    bqMissReason:missReason,preLock:pre,atLock,score:pre.score,partialScore:pre.partialScore,partialMax:pre.partialMax};
}
