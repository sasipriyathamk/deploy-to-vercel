import {istDateTime,usd} from "@/lib/ui/format";
import {marketEvidenceDisplay,type DisplayMarketFields} from "@/lib/ui/market-evidence-display";
import type {ResearchObservation} from "@/lib/ui/research-desk";
function When({at}:{at:number|null}){return at===null?<>Unknown</>:<time dateTime={new Date(at).toISOString()}>{istDateTime(at)} IST</time>}
export function MarketEvidenceCard({token,research,now}:{token:DisplayMarketFields;research:ResearchObservation|null;now:number}){
 const x=marketEvidenceDisplay(token,research,now);
 return <section className="card pad k-market-evidence" aria-labelledby="market-evidence-title">
  <div className="sec-h"><div><span className="k-eyebrow">Read what each number means</span><h2 id="market-evidence-title">Market evidence &amp; basis</h2></div><span className="dim">{x.state}</span></div>
  <dl className="k-market-evidence-grid">
   <div><dt>Displayed cap</dt><dd>{usd(x.cap)}</dd><small>Stored headline · price clock <When at={x.clock}/> · provider lineage unverified</small></div>
   <div><dt>Ratio basis</dt><dd>{x.basis} · {usd(x.base)}</dd><small>Basis event <When at={x.basisEventAt}/> · not necessarily a source quote time</small></div>
   <div><dt>Independent direct receipt</dt><dd>{x.direct?usd(x.direct.mc):"Unavailable"}</dd><small>{x.direct?<>{x.direct.source} · {x.direct.dex} · marketCap · observed <When at={x.direct.observed}/> · received <When at={x.direct.received}/></>:"No verified comparable receipt"}</small></div>
  </dl>
  <p className="dim">{x.comparison} {x.receiptAvailability}.</p>
  <details><summary>Why the numbers can differ</summary><p className="dim">Headline cap can be selected from stored pipeline, Intel or undated lock fallback. Independent direct receipts use a specific pool and market-cap origin. Missing, stale or quarantined evidence is not zero. Gain ratios compare stored cap with the stated baseline; they are not executable returns or verified trade costs. Checkpoint due/late/missed status cannot be inferred from a recheck timestamp alone.</p></details>
 </section>
}
