import type {storedMarketClockDisplay} from "@/lib/ui/checkpoint-evidence";
import {istDateTime,usd} from "@/lib/ui/format";
import {marketEvidenceDisplay,type DisplayMarketFields} from "@/lib/ui/market-evidence-display";
import type {ResearchObservation} from "@/lib/ui/research-desk";
function When({at}:{at:number|null}){return at===null?<>Unknown</>:<time dateTime={new Date(at).toISOString()}>{istDateTime(at)} IST</time>}
export function MarketEvidenceCard({token,research,now,stored}:{token:DisplayMarketFields;research:ResearchObservation|null;now:number;stored?:ReturnType<typeof storedMarketClockDisplay>}){
 const x=marketEvidenceDisplay(token,research,now);
 return <section className="card pad k-market-evidence" aria-labelledby="market-evidence-title">
  <div className="sec-h"><div><span className="k-eyebrow">Read what each number means</span><h2 id="market-evidence-title">Market evidence &amp; basis</h2></div><span className="dim">{x.state}</span></div>
  <dl className="k-market-evidence-grid">
   <div><dt>Displayed cap</dt><dd>{usd(x.cap)}</dd><small>Stored headline · price clock <When at={x.clock}/> · provider lineage unverified</small></div>
   <div><dt>Ratio basis</dt><dd>{x.basis} · {usd(x.base)}</dd><small>Basis event <When at={x.basisEventAt}/> · not necessarily a source quote time</small></div>
   <div><dt>Independent direct receipt</dt><dd>{x.direct?usd(x.direct.mc):"Unavailable"}</dd><small>{x.direct?<>{x.direct.source} · {x.direct.dex} · marketCap · observed <When at={x.direct.observed}/> · received <When at={x.direct.received}/></>:"No verified comparable receipt"}</small></div>
  </dl>
  {stored&&<details><summary>Canonical receipt &amp; actual checkpoint clocks <small>· {stored.checkpoints.filter(c=>c.verified).length} verified of {stored.checkpoints.length}</small></summary><dl className="k-market-evidence-grid">
   <div><dt>Canonical market receipt</dt><dd>{stored.receipt?usd(stored.receipt.trueMcap):"Unavailable"}</dd><small>{stored.receipt?<>{stored.receipt.source} · {stored.receipt.scope} · {stored.receipt.capOrigin??"cap basis unknown"} · {stored.receipt.freshness} · {stored.receipt.clockKind} <When at={stored.receipt.observedAt}/> · received <When at={stored.receipt.receivedAt}/></>:"No proven canonical receipt; legacy headline separate."}</small></div>
   <div><dt>Frozen entry receipt</dt><dd>{stored.entryReceipt?usd(stored.entryReceipt.trueMcap):"Unavailable"}</dd><small>{stored.entryReceipt?<>{stored.entryReceipt.source} · <When at={stored.entryReceipt.observedAt}/></>:"Legacy entry quote provenance unknown"}</small></div>
   <div><dt>Dated lock gain</dt><dd>{stored.lockGain.gainPct==null?"Unknown":stored.lockGain.gainPct.toFixed(1)+"% · "+stored.lockGain.basis}</dd><small><When at={stored.lockGain.at}/> · actual stored basis; not executable return</small></div>
   <div><dt>First capture clocks</dt><dd>Receipt <When at={stored.firstReceivedAt}/></dd><small>First market quote <When at={stored.firstQuoteAt}/></small></div>
  </dl><div className="k-market-evidence-grid">{stored.checkpoints.map(c=><div key={c.stage}><b>{c.stage.toUpperCase()} · {c.state}</b><small>Target <When at={c.targetAt}/><br/>Actual <When at={c.observedAt}/><br/>Recorded <When at={c.recordedAt}/><br/>{c.verified?(c.gainPct===null?(c.stage==="t0"?"Canonical baseline":"Canonical gain unavailable"):c.gainPct.toFixed(1)+"% "+c.basis+" at actual clock"):"No canonical gain verified"}</small></div>)}</div><p className="dim">A target is nominal, not evidence of a quote. Legacy alert path stays historical/unverified.</p></details>}
  <p className="dim">{x.comparison} {x.receiptAvailability}.</p>
  <details><summary>Why the numbers can differ</summary><p className="dim">Headline cap can be selected from stored pipeline, Intel or undated lock fallback. Independent direct receipts use a specific pool and market-cap origin. Missing, stale or quarantined evidence is not zero. Gain ratios compare stored cap with the stated baseline; they are not executable returns or verified trade costs. Checkpoint due/late/missed status cannot be inferred from a recheck timestamp alone.</p></details>
 </section>
}
