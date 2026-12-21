import type { QualitativeWorkspace } from "@/lib/research/qualitative";
import type { ResearchEvidence } from "@/lib/research/types";
import type { TokenDetail } from "@/lib/ui/data";
import type { loadBuyerQuality } from "@/lib/buyer-quality/read";
import { usd, xs, istDateTime } from "@/lib/ui/format";
import { buildBriefTimeline, receiptTiming, reviewFreshness } from "@/lib/ui/research-brief";
import s from "./token-research-brief.module.css";

const stamp=(at:number|null|undefined)=>at?istDateTime(at)+" IST":"Not recorded";
const pct=(v:number|null|undefined)=>v==null?"—":(v*100).toFixed(1)+"%";
type Props={ detail:TokenDetail; workspace:QualitativeWorkspace; research:ResearchEvidence|null; quality:Awaited<ReturnType<typeof loadBuyerQuality>>|null; available:boolean; cacheAt:number|null };
export function TokenResearchBrief({detail:d,workspace:w,research,quality,available,cacheAt}:Props){
  const t=d.item, q=quality?.latest, lock=t.lock, ai=research?.ai;
  const authors=new Set(w.theses.filter(x=>x.handle.toLowerCase()!=="unknown").map(x=>x.handle.toLowerCase())).size;
  const links=w.links.filter(l=>l.kind!=="explorer");
  const keywords=[...w.keywords].sort((a,b)=>b.authors-a.authors||b.posts-a.posts||a.keyword.localeCompare(b.keyword)).slice(0,6);
  const timing=receiptTiming(w.theses,lock?.at??null,d.lockHit2xAt);
  const rows=buildBriefTimeline({wallets:d.walletBuys,lockAt:lock?.at??null,lockMc:lock?.entry??null,hit2xAt:d.lockHit2xAt,peakAt:d.lockPeakAt,peakMc:lock?.peak??null,theses:w.theses});
  const verified=links.filter(l=>l.status==="profile match"||l.status==="reference exists").length;
  const fomoKnown=available||w.theses.length>0;
  const review=reviewFreshness(ai?.asOf??null,ai?.result!=null,[w.metadataAt,w.reportAt,cacheAt,...w.theses.map(t=>t.receivedAt),...links.map(l=>l.receivedAt)]);
  const classifications={catalyst_to_verify:"Catalyst to verify",risk_to_verify:"Risk to verify",mixed:"Mixed evidence",insufficient_evidence:"Insufficient evidence"} as const;
  const sourceLabels:Record<string,string>={identity:"Project identity",fomo:"FOMO",social_posts:"Social posts",project_links:"Links",keywords:"Keywords",profiles:"Profiles",web_results:"Web results",evidence_limits:"Evidence limits"};
  return <section id="research-brief" className={s.brief} aria-labelledby="brief-title">
    <header className={s.header}><div><h2 id="brief-title">Research brief</h2><p>Stored evidence at a glance, with source timing and missing data.</p></div><a href="#observations">Full research ↓</a></header>
    <div className={s.metrics} aria-label="Market context, separate from qualitative judgment">
      <div><small>Frozen lock MC</small><strong>{usd(lock?.entry)}</strong><small>{lock?stamp(lock.at):"No active lock"}</small></div>
      <div><small>Latest reported MC</small><strong>{usd(t.mcap)}</strong><small>{stamp(t.priceAt)} · stored update</small></div>
      <div><small>Observed lock peak</small><strong>{lock?xs(t.peakX):"—"}</strong><small>{lock?usd(lock.peak):"No active lock"}</small></div>
      <div><small>Buyer quality</small><strong>{q?.score!=null?q.score+"/60":"—"}</strong><small>{q? q.coverage+"/6 inputs · "+(q.stale?"Stale · ":"")+stamp(q.at):"Not collected"}</small></div>
    </div>
    <div className={s.ai}>
      <div className={s.header}><h3>AI research observations</h3><span className={s.aiStatus}>{ai?.result?classifications[ai.result.classification]:research?"Awaiting review":"Not enrolled"}</span></div>
      {ai?.result?<><p className={s.aiSummary}>{ai.result.summary}</p>
        {ai.result.observations.length>0&&<ul className={s.aiList}>{ai.result.observations.map((o,i)=><li key={i}>{o.text}<small>{o.sources.map(x=>sourceLabels[x]??x).join(" · ")}</small></li>)}</ul>}
        <div className={s.aiFoot}><div><b>Uncertainty</b>{ai.result.gaps.length?<ul>{ai.result.gaps.map((g,i)=><li key={i}>{g}</li>)}</ul>:<p>No gaps listed by model; not proof of completeness.</p>}</div><div><b>Next verification</b><p>{ai.result.nextCheck}</p></div></div>
        <p className={s.note}>Evidence as of {stamp(review.asOf)} · Generated {stamp(ai.generatedAt?Date.parse(ai.generatedAt):null)} · {ai.model??"Model not recorded"}</p>
      </>:<p className={s.note}>No saved AI conclusion yet. The current retained evidence and timeline below remain available without waiting for a model.</p>}
      <p className={s.aiFreshness}>{review.message}{ai?.attemptAt?" · Latest attempt: "+stamp(Date.parse(ai.attemptAt))+" ("+ai.status.replaceAll("_"," ")+")":""}</p>
    </div>
    <div className={s.columns}>
      <div className={s.panel}>
        <h3>Qualitative evidence</h3>
        {w.description&&<p className={s.description}>{w.description} <small>Project-listed · {stamp(w.metadataAt)}</small></p>}
        <dl className={s.facts}>
          <dt>FOMO theses / author IDs</dt><dd>{fomoKnown?w.theses.length+" / "+authors:"Unavailable"}</dd>
          <dt>Observed keywords</dt><dd>{w.keywords.length||"—"}</dd>
          <dt>Non-explorer links</dt><dd>{links.length||"—"}</dd>
          <dt>Reference or profile checks</dt><dd>{verified?verified+" saved checks":"None saved"}</dd>
          <dt>Separate social research</dt><dd>{w.reportAt?stamp(w.reportAt):"Not collected"}</dd>
          <dt>AI review</dt><dd>{ai?.result?"Available":research?(ai?.status==="invalid_output"?"Invalid output · awaiting review":"Awaiting review"):"Not enrolled"}</dd>
        </dl>
        <p className={s.note}>Last FOMO cache receipt: {stamp(cacheAt)}. Profile matches and existing references do not establish claim truth.</p>
      </div>
      <div className={s.panel}>
        <h3>Most discussed keywords</h3>
        {keywords.length?<table className={s.table}><thead><tr><th>Term</th><th>Records</th><th>Authors</th></tr></thead><tbody>{keywords.map(k=><tr key={k.category+":"+k.keyword}><td><b>{k.keyword}</b><small>{k.category} · first published {stamp(k.firstAt)}</small></td><td>{k.posts}</td><td>{k.authors}</td></tr>)}</tbody></table>:<p className={s.note}>No retained matching terms.</p>}
        <p className={s.note}>Mentions are discussion, not endorsement or independent confirmation.</p>
        <div className={s.links}>{links.slice(0,4).map(l=><a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label} ↗ <small>{l.status}</small></a>)}<a href="#verification">All sources</a></div>
      </div>
    </div>
    <div className={s.columns}>
      <div className={s.panel}>
        <h3>Evidence timeline</h3>
        {rows.length?<ol className={s.timeline}>{rows.map(r=><li key={r.id}><time>{stamp(r.at)}</time><div><b>{r.label}</b><small>{r.detail}</small></div></li>)}</ol>:<p className={s.note}>No dated observations retained.</p>}
        <div className={s.timing}><b>Was the thesis available early?</b><p>{timing.lockMessage}</p><p>{timing.milestoneMessage}</p></div>
      </div>
      <div className={s.panel}>
        <h3>Latest market observations</h3>
        <p className={s.note}>Separate market context; not inputs to narrative judgment.</p>
        <dl className={s.facts}>
          <dt>Liquidity (last reported)</dt><dd>{usd(d.liq)}</dd>
          <dt>Holder growth</dt><dd>{pct(q?.factors.find(f=>f.label==="Holder growth")?.value)}</dd>
          <dt>Buy share · 1h</dt><dd>{pct(q?.current.buy)}</dd>
          <dt>Bot share</dt><dd>{pct(q?.current.bots)}</dd>
          <dt>Bundler share</dt><dd>{pct(q?.current.bundlers)}</dd>
          <dt>Rank top 10 share</dt><dd>{pct(q?.current.top10)}</dd>
          <dt>Tracked wallets (retained)</dt><dd>{d.walletBuys.length}</dd>
        </dl>
        <p className={s.note}>Rank observation: {stamp(q?.at)}{q?.stale?" · Stale":""}. Amounts and holder counts may use different observation times.</p>
        {q?.warnings.length?<div className={s.timing}><b>Recorded warnings</b><p>{q.warnings.join(" · ")}</p></div>:null}
        <a href="#market-history">Full market history ↓</a>
      </div>
    </div>
  </section>
}
