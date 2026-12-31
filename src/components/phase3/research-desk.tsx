import Link from "next/link";
import {Avatar} from "@/components/ui/avatar";
import {Money,Stamp,Frame,Empty} from "./workspace";
import {FILTERS,FILTER_TITLES,RESEARCH_COHORT_CAP,RESEARCH_PAGE_SIZE,RESEARCH_CHECK_CAP,selectResearch,researchPagination,type FilterKey,type ResearchFilters,type ResearchItem,type ResearchObservation} from "@/lib/ui/research-desk";

const freshness={recent:"Recent direct quote",older:"Older direct quote",stale:"Stale direct quote",unverified:"Unverified quote"} as const;
const tones={"Building":"neutral","Expansion observed":"observed","Reclaim watch":"caution","Reclaim observed":"observed","Holding":"neutral","Cooling":"caution","Failed":"adverse","Unverified":"unknown"} as const;
function When({at}:{at:number|null}){return <Stamp value={at===null?null:new Date(at).toISOString()}/>}
function pct(x:number|null){return x===null?"Unknown":(x>0?"+":"")+x.toFixed(1)+"%"}
function engine(t:ResearchItem){return t.lockedAt!==null?"Recorded confidence lock":t.held?"Historical hold":t.status==="rejected_junk"?"Recorded pipeline rejection":"No recorded lock"}
function ObservationTag({o}:{o:ResearchObservation}){return <span className={"research-state "+tones[o.label]}>{o.label}</span>}
function Evidence({o}:{o:ResearchObservation}){return <span className={"research-evidence "+o.evidence}>{freshness[o.evidence]}</span>}
function Info({title,children}:{title:string;children:React.ReactNode}){return <div><dt>{title}</dt><dd>{children}</dd></div>}
function EvidenceTimes({o}:{o:ResearchObservation}){return <p className="research-small">{o.quote?<>Direct DexScreener · marketCap · observed <When at={o.quote.observed}/> · received <When at={o.quote.received}/></>:"No comparable direct quote."} · lifecycle <When at={o.lifeAt}/>{o.matchedLife?" · matches latest cap":" · not verified against latest cap"}</p>}
function Metrics({o}:{o:ResearchObservation}){return <dl className="research-metrics"><Info title="Observed cap"><Money value={o.quote?.mc}/></Info><Info title="Observed liquidity"><Money value={o.quote?.liq}/></Info><Info title="Same-pool move">{pct(o.move)}</Info><Info title="Sample peak cap"><Money value={o.sampledPeak}/></Info><Info title="Sample drawdown">{o.sampledDrawdown===null?"Unknown":o.sampledDrawdown.toFixed(1)+"%"}</Info></dl>}
function Lifecycle({o}:{o:ResearchObservation}){return <p className="research-small">Recorded lifecycle: {o.lifeStage?.replaceAll("_"," ")||"Unknown"} · waves {o.waves??"Unknown"} · recoveries {o.recoveries??"Unknown"}{o.recoveryAt!==null&&<> · latest recovery <When at={o.recoveryAt}/></>}{o.deadAt!==null&&<> · adverse record <When at={o.deadAt}/></>}. Historical context, not a current state proof.</p>}
export function ResearchOverview({data}:{data:ResearchItem|null}){
 return <section className="card pad research-overview" aria-labelledby="research-overview-title">
  <div className="sec-h"><div><span className="k-eyebrow">Research v0.1 · factual only</span><h2 id="research-overview-title">Condition at a glance</h2></div><Link href="/?lane=research" prefetch={false} className="back">Research desk →</Link></div>
  {!data?<p role="status">Observation evidence unavailable. No condition inferred.</p>:<>
   <div className="research-lanes"><div><span>Engine record</span><strong>{engine(data)}</strong><small>Current confidence {data.confidence??"Unknown"}{data.lockedAt!==null&&<> · locked at {data.lockConfidence??"Unknown"}</>}</small></div>
    <div><span>Observed condition</span><ObservationTag o={data.observation}/><small>{data.observation.reason}</small></div>
    <div><span>Evidence coverage</span><Evidence o={data.observation}/><small>{data.observation.quote?<>Observed <When at={data.observation.quote.observed}/></>:"Missing or conflicting source/time evidence"}{data.observation.quote?.liq==null?" · liquidity unknown":""}</small></div>
   </div><details className="terminal-research-details"><summary>Observed market metrics, lifecycle &amp; source clocks</summary><Metrics o={data.observation}/><Lifecycle o={data.observation}/><EvidenceTimes o={data.observation}/></details>
   <details><summary>What these labels mean</summary><p className="research-small">Descriptive only. A recent direct quote is not proof of complete collection or eligibility. Comparisons use up to {RESEARCH_CHECK_CAP} newest receipts in 72h, same pool and provider, no quarantined/mixed/FDV data. Peak/drawdown are sampled, not all-time or executable. Reclaim means a stored recovery event, not a guaranteed full reclaim. Failed means an actual dated adverse lifecycle record; missing/stale is Unverified. No new prediction or change to scoring.</p></details>
  </>}
 </section>
}
function ResearchCard({t}:{t:ResearchItem}){
 const o=t.observation;
 return <article className="card research-card">
  <Link className="research-token" href={"/tokens/"+t.mint} prefetch={false}><Avatar src={t.image} label={t.symbol} size={46}/><div><h2>{t.symbol}</h2><small className="dim">{t.name||t.mint.slice(0,12)}</small></div><span aria-hidden>›</span></Link>
  <div className="research-card-engine"><small>ENGINE RECORD</small><strong>{engine(t)}</strong><span>Confidence {t.confidence??"Unknown"}{t.lockedAt!==null?(" · lock "+(t.lockConfidence??"Unknown")):""}</span></div>
  <div className="research-card-state"><small>OBSERVED CONDITION</small><ObservationTag o={o}/><p>{o.reason}</p></div>
  <div className="research-card-evidence"><small>EVIDENCE COVERAGE</small><Evidence o={o}/><small>{o.quote?.liq==null?"Liquidity unknown":o.quote.liq<8500?"Stored liquidity below $8,500":"Stored liquidity at / above $8,500"}</small></div>
  <Metrics o={o}/>
  <details><summary>Receipt scope &amp; source</summary><Lifecycle o={o}/><EvidenceTimes o={o}/><p className="research-small">First seen <When at={t.firstSeenAt}/> · discovery source {t.source||"Unknown"}{t.held?" · historical hold":t.released?" · recorded release from hold":""}. {o.checkCount} retained check receipts in 72h{o.checkCapped?" (newest bounded sample)":""}. {o.quarantineCapped?"Quarantine sample capped; direct comparison withheld.":o.comparisonIssue||"Same-pool comparison available."}</p></details>
 </article>
}
type DeskData={items:ResearchItem[];capped:boolean;asOf:number};
const sortOptions=[["newest","Newest first seen"],["confidence","Confidence high first"],["cap","Recent cap high first"],["move","Observed move high first"],["drawdown","Sample drawdown high first"]];
export function ResearchDesk({data,filters,page:requestedPage}:{data:DeskData|null;filters:ResearchFilters;page:number}){
 const selected=data?selectResearch(data.items,filters):[];
 const {page,pages,start,end}=researchPagination(selected.length,requestedPage),rows=selected.slice(start,end);
 const active=(Object.keys(FILTERS) as FilterKey[]).filter(k=>filters[k]!=="any");
 const quickKeys=["confidence","label","freshness","cap"] as const;
 const advancedKeys:FilterKey[]=["engine","liquidity","move","peak","drawdown"];
 const advancedActive=advancedKeys.filter(k=>filters[k]!=="any").length+(filters.sort!=="newest"?1:0);
 const field=(k:FilterKey)=><label key={k}>{FILTER_TITLES[k]}<select name={k} aria-label={FILTER_TITLES[k]} defaultValue={filters[k]}>{FILTERS[k].map(([v,name])=><option key={v} value={v}>{name}</option>)}</select></label>;
 const href=(p:number)=>"/?"+new URLSearchParams({lane:"research",...filters,page:String(p)});
 return <Frame title="Research desk" eyebrow="Research v0.1" description="A bounded observation workspace. Engine record, observed condition and evidence coverage are distinct. No validated forecast, entry recommendation or scoring change.">
 <div className="research-topline"><Link href="/" prefetch={false}>← Live feed (unchanged)</Link><Link href="/system#coverage" prefetch={false}>Coverage &amp; receipts →</Link></div>
 {!data?<Empty>Stored research receipts unavailable. No result inferred.</Empty>:<>
 <section className="p3-panel research-scope"><div><span className="p3-kicker">FILTER SCOPE</span><h2>{data.items.length} observed {data.items.length===1?"token":"tokens"}{data.capped?" · capped":""}</h2><p>Newest {RESEARCH_COHORT_CAP} first-seen tokens in 7 days{data.capped?"; more exist outside this sample":""}. Includes held and below-floor observations, not the Live eligible universe. Filters and sort apply only to this sample before pagination. Unknowns sort last.</p></div><small>As of <When at={data.asOf}/></small></section>
 <form key={JSON.stringify(filters)} action="/" className="p3-panel research-filters" aria-label="Research filters">
  <input type="hidden" name="lane" value="research"/>
  <div className="research-filter-top"><h2>Filters <span className="terminal-filter-count">{active.length+(filters.q?1:0)} active</span></h2><Link href="/?lane=research" prefetch={false}>Clear all</Link></div>
  <label className="research-search">Search within sample<input name="q" type="search" maxLength={100} defaultValue={filters.q} placeholder="Symbol, name or mint"/></label>
  <div className="research-filter-grid">{quickKeys.map(field)}</div>
  <details className="research-advanced" open={advancedActive>0||undefined}><summary>Advanced filters &amp; sorting{advancedActive>0?" · "+advancedActive+" active":""}</summary><div className="research-filter-grid">{advancedKeys.map(field)}<label>Sort<select name="sort" aria-label="Sort" defaultValue={filters.sort}>{sortOptions.map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label></div></details>
  <div className="research-filter-top"><span>{active.length+(filters.q?1:0)} active filters</span><button type="submit">Apply filters</button></div>
 </form>
 <div className="research-results"><strong>{selected.length} {selected.length===1?"match":"matches"} in {data.items.length} sampled {data.items.length===1?"token":"tokens"}</strong><small>{rows.length?((page-1)*RESEARCH_PAGE_SIZE+1)+"–"+((page-1)*RESEARCH_PAGE_SIZE+rows.length):"0"} shown</small></div>
 {active.length>0||filters.q?<div className="research-chips">{filters.q&&<span>Search: {filters.q}</span>}{active.map(k=><span key={k}>{FILTER_TITLES[k]}: {FILTERS[k].find(x=>x[0]===filters[k])?.[1]}</span>)}</div>:null}
 <div className="research-grid">{rows.map(t=><ResearchCard key={t.mint} t={t}/>)}</div>
 {!rows.length&&<Empty>No observations match the selected filters. Clear filters to try again. Unknown is not a negative outcome.</Empty>}
 <nav className="p3-pagination" aria-label="Research pages">{page>1&&<Link href={href(page-1)} prefetch={false}>Previous</Link>}<span>Page {page} of {pages}</span>{page<pages&&<Link href={href(page+1)} prefetch={false}>Next</Link>}</nav>
 <details className="p3-panel"><summary>How these observations work</summary><p className="research-small">Only a timestamped direct DexScreener marketCap receipt from a known pool can support current measurements. Recent ≤15m; older/stale/invalid never supplies a current cap or liquidity filter. Moves compare distinct same-pool observations; peak/drawdown are bounded sample facts, not lock-entry return or all-time peak. Labels use dated lifecycle records only when they match the latest cap, or a measured ≥15% rise / ≥20% fall. A Failed label requires a matching dated adverse record; missing evidence never means failed. Existing confidence and lock decisions remain separate. No unvalidated probabilities or model predictions.</p></details>
 </>}
 </Frame>
}
