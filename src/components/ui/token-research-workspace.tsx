import type { ResearchAiView } from "@/lib/research/ai-types";
import type { QualitativeWorkspace,VerifyLink } from "@/lib/research/qualitative";
import type { ResearchEvidence } from "@/lib/research/types";
import { istDateTime } from "@/lib/ui/format";
import { ArrowUpRight, BookOpen, CircleHelp, Clock3, FileCheck2, Fingerprint, Link2, MessageSquareText, Sparkles, Tags } from "lucide-react";
import s from "./token-research-workspace.module.css";

const stamp=(at:number|null|undefined)=>at!=null&&Number.isFinite(at)?istDateTime(at)+" IST":"Not recorded";
const date=(at:string|null|undefined)=>at?stamp(Date.parse(at)):"Not recorded";
const labels={catalyst_to_verify:"Catalyst to verify",risk_to_verify:"Risk to verify",mixed:"Mixed evidence",insufficient_evidence:"Insufficient evidence"} as const;
const sources:Record<string,{label:string;href:string}>={identity:{label:"Project identity",href:"#verification"},fomo:{label:"FOMO theses",href:"#theses"},pump_fomo:{label:"PumpFOMO claims",href:"#pump-theses"},social_posts:{label:"Social posts",href:"#social-evidence"},project_links:{label:"Verification links",href:"#verification"},keywords:{label:"Keywords",href:"#keywords"},profiles:{label:"Profile checks",href:"#verification"},web_results:{label:"Web results",href:"#verification"},evidence_limits:{label:"Evidence limits",href:"#observations"}};
const linkTone=(status:VerifyLink["status"])=>status==="profile match"||status==="reference exists"?s.good:status==="unavailable"?s.warn:status==="unverified"?s.muted:s.blue;
function LinkItem({item}:{item:VerifyLink}){return <a className={s.linkItem} href={item.url} target="_blank" rel="noopener noreferrer">
  <span className={s.linkTitle}><Link2 size={16} aria-hidden/><b>{item.label}</b><ArrowUpRight size={15} aria-hidden/></span>
  <small className={s.linkUrl}>{item.url}</small><span className={s.linkMeta}><span className={linkTone(item.status)}>{item.status}</span>{item.receivedAt!=null&&<small>{stamp(item.receivedAt)}</small>}</span>
  <small>{item.detail}</small>
</a>;}
export function TokenResearchWorkspace({workspace:w,research,cacheAt,available,lockAt,aiOverride}:{workspace:QualitativeWorkspace;research:ResearchEvidence|null;cacheAt:number|null;available:boolean;lockAt:number|null;aiOverride?:ResearchAiView|null}){
  const ai=aiOverride??research?.ai, result=ai?.result, mainLinks=w.links.filter(l=>l.kind==="project"||l.kind==="profile"), lookups=w.links.filter(l=>l.kind==="explorer"), references=w.links.filter(l=>!["project","profile","explorer"].includes(l.kind));
  const fomoOnly=research?.referenceSource.startsWith("FOMO queue:")===true;
  const authors=new Set(w.theses.filter(t=>t.handle.toLowerCase()!=="unknown").map(t=>t.handle.toLowerCase())).size;
  const publishedBefore=lockAt==null?null:w.theses.filter(t=>t.publishedAt!=null&&t.publishedAt<=lockAt).length;
  const receivedBefore=lockAt==null?null:w.theses.filter(t=>t.receivedAt!=null&&t.receivedAt<=lockAt).length;
  return <div className={s.workspace}>
    <nav className={s.nav} aria-label="Token sections">
      <a href="#observations"><Sparkles size={16}/>Observations</a><a href="#keywords"><Tags size={16}/>Keywords</a><a href="#verification"><FileCheck2 size={16}/>Verification</a><a href="#theses"><BookOpen size={16}/>Theses</a><a href="#pump-theses"><BookOpen size={16}/>PumpFOMO</a><a href="#social-evidence"><MessageSquareText size={16}/>Social evidence</a><a href="#market-history"><Clock3 size={16}/>Market history</a>
    </nav>
    <section id="observations" className={s.observations}>
      <header className={s.sectionHead}><div><span className={s.eyebrow}><Sparkles size={15}/> QUALITATIVE RESEARCH</span><h2>Model observations</h2></div><span className={s.status}>{result?labels[result.classification]:fomoOnly?"FOMO-only queue":(research||ai)?"Awaiting review":"Not in research queue"}</span></header>
      <p className={s.description}>Narrative, identity, community claims and source evidence only. Market cap, volume and trading scores are excluded from this judgment.</p>
      {result?<><div className={s.summary}><h3>Research interpretation</h3><p>{result.summary}</p></div>
      <div className={s.observationGrid}>
        <div><h3><Fingerprint size={16}/>Evidence-backed observations</h3>{result.observations.length?result.observations.map((o,i)=><div key={i} className={s.observation}><p>{o.text}</p><div className={s.sourceChips}>{o.sources.map((x,j)=><a key={x+j} href={sources[x]?.href??"#observations"}>{sources[x]?.label??x}</a>)}</div></div>):<p className={s.empty}>No supported observation returned.</p>}</div>
        <div><h3><CircleHelp size={16}/>What remains uncertain</h3>{result.gaps.length?<ul className={s.gaps}>{result.gaps.map((x,i)=><li key={i}>{x}</li>)}</ul>:<p className={s.empty}>No gaps listed by model; not proof of completeness.</p>}<div className={s.next}><b>Next verification</b><p>{result.nextCheck}</p></div></div>
      </div>
      <div className={s.timeline}><Clock3 size={16}/><div><b>Narrative chronology</b><p>{result.milestones}</p></div></div>
      <footer className={s.footer}>Evidence collected {date(ai?.asOf)} · Generated {date(ai?.generatedAt)} · {ai?.model??"Gateway"} · Latest attempt: {ai?.status??"unknown"}</footer>
      </>:<div className={s.pending}><Clock3 size={22}/><div><b>{fomoOnly?"FOMO collection only":(research||ai)?"Waiting for a qualitative review":"No automated review enrolled"}</b><p>{fomoOnly?"Free FOMO collection does not enroll this token into the AI review queue.":(research||ai)?"The hourly queue will process this token when due. Evidence below is available now; no model conclusion has been inferred.":"Stored evidence below remains available. Automatic reviews are limited to the existing research cohort."}</p>{ai?.attemptAt&&<small>Latest attempt {date(ai.attemptAt)} · {ai.status}</small>}</div></div>}
      <div className={s.coverage}>
        <div><small>Retained FOMO theses</small><strong>{available||w.theses.length?w.theses.length:"—"}</strong></div>
        <div><small>Known FOMO authors</small><strong>{available||w.theses.length?authors:"—"}</strong></div>
        <div><small>Observed keywords</small><strong>{w.keywords.length||"—"}</strong></div>
        <div><small>Non-explorer links</small><strong>{mainLinks.length+references.length||"—"}</strong></div>
      </div>
    </section>
    <div className={s.two}>
      <section id="keywords" className={s.section}><header className={s.sectionHead}><div><span className={s.eyebrow}><Tags size={15}/> OBSERVED TERMS</span><h2>Keyword construction</h2></div></header>
        <p className={s.description}>Extracted from retained FOMO and non-spam, token-associated social text. A keyword is a claim signal, not a verified fact.</p>
        {w.description&&<div className={s.descriptionBox}><b>Project description as listed</b><p>{w.description}</p><small>{stamp(w.metadataAt)}</small></div>}
        {w.keywords.length?<><div className={s.keywordGrid}>{w.keywords.slice(0,14).map(k=><div key={k.category+":"+k.keyword}><span>{k.category}</span><b>{k.keyword}</b><small>{k.posts} records · {k.authors} author IDs</small>{k.firstAt&&<small>{stamp(k.firstAt)}</small>}</div>)}</div>
        {w.keywords.length>14&&<details className={s.details}><summary>All {w.keywords.length} observed terms</summary><ul>{w.keywords.map(k=><li key={k.category+":"+k.keyword}>{k.keyword} · {k.category} · {k.posts} records</li>)}</ul></details>}</>:<p className={s.empty}>No matching qualitative keywords in retained text.</p>}
        {w.entities.length>0&&<p className={s.description}>Mentioned handles (unverified): {w.entities.slice(0,12).join(" · ")}</p>}
      </section>
      <section id="verification" className={s.section}><header className={s.sectionHead}><div><span className={s.eyebrow}><FileCheck2 size={15}/> SOURCE LINKS</span><h2>Verification desk</h2></div></header>
        <p className={s.description}>Every link is a stored reference or a mint lookup. Profile matches and resource existence do not establish ownership or validate a claim.</p>
        <h3>Project and profile links</h3>{mainLinks.length?<div className={s.links}>{mainLinks.map(l=><LinkItem key={l.url} item={l}/>)}</div>:<p className={s.empty}>No saved project links.</p>}
        <h3>References and independent search results</h3>{references.length?<><div className={s.links}>{references.slice(0,6).map(l=><LinkItem key={l.url} item={l}/>)}</div>{references.length>6&&<details className={s.details}><summary>All {references.length} references</summary><div className={s.links}>{references.slice(6).map(l=><LinkItem key={l.url} item={l}/>)}</div></details>}</>:<p className={s.empty}>No saved independent references.</p>}
        <h3>Mint lookups</h3><div className={s.explorers}>{lookups.map(l=><a href={l.url} key={l.url} target="_blank" rel="noopener noreferrer">{l.label}<ArrowUpRight size={14}/></a>)}</div>
      </section>
    </div>
    <section id="theses" className={s.section}><header className={s.sectionHead}><div><span className={s.eyebrow}><BookOpen size={15}/> ORIGINAL CLAIMS</span><h2>FOMO thesis log</h2></div><span className={s.status}>{w.theses.length} retained</span></header>
      <p className={s.description}>Latest cache receipt: {stamp(cacheAt??(research?.fomoAt?Date.parse(research.fomoAt):null))}. Published time and first retained receipt are distinct. Claims remain unverified.</p>
      <p className={s.description}>Automatic check: {research?.status??"Not yet checked"} · Last attempt: {date(research?.attemptAt)} · Provider-reported total: {research?.total??"Unknown"}. <a href="/research/fomo">View refresh queue</a>.</p>
      {publishedBefore!=null&&<p className={s.description}>{publishedBefore} published before lock · {receivedBefore} received before lock (among retained records). Cache-only receipts are latest observed cache times, not reconstructed first receipts.</p>}
      {w.theses.length?<><div className={s.claims}>{w.theses.slice(0,6).map(t=><Thesis key={t.id} t={t}/>)}</div>{w.theses.length>6&&<details className={s.details}><summary>Show remaining {w.theses.length-6} theses</summary><div className={s.claims}>{w.theses.slice(6).map(t=><Thesis key={t.id} t={t}/>)}</div></details>}</>:<p className={s.empty}>{available?"No retained theses yet.":"FOMO history unavailable. No claim inferred."}</p>}
    </section>
    <section id="social-evidence" className={s.section}><span id="socials" style={{scrollMarginTop:105}}/><header className={s.sectionHead}><div><span className={s.eyebrow}><MessageSquareText size={15}/> STORED SOCIAL RESEARCH</span><h2>Social evidence</h2></div><span className={s.status}>{w.reportAt?stamp(w.reportAt):"Not collected"}</span></header>
      {w.feeds.length>0&&<div className={s.coverage}>{w.feeds.map(f=><div key={f.source}><small>{f.source}</small><strong>{f.posts}</strong><small>{f.authors} author IDs</small></div>)}</div>}
      {w.posts.length?<><div className={s.claims}>{w.posts.slice(0,5).map((p,i)=><div className={s.claim} key={i}><b>{p.author??"Unknown author"} · {p.platform}</b><small>{stamp(p.publishedAt)} · {p.cls}{p.tickerOnly?" · ticker-only":""}</small><p>{p.text}</p></div>)}</div>{w.posts.length>5&&<details className={s.details}><summary>Show {w.posts.length-5} more saved posts</summary><div className={s.claims}>{w.posts.slice(5).map((p,i)=><div className={s.claim} key={i}><b>{p.author??"Unknown author"} · {p.platform}</b><small>{stamp(p.publishedAt)} · {p.cls}</small><p>{p.text}</p></div>)}</div></details>}</>:<p className={s.empty}>No saved social posts.</p>}
      {w.sources.length>0&&<details className={s.details}><summary>Source collection status</summary><ul>{w.sources.map((x,i)=><li key={i}>{x.source} · {x.state} · {x.detail}</li>)}</ul></details>}
    </section>
  </div>;
}
function Thesis({t}:{t:QualitativeWorkspace["theses"][number]}){return <article className={s.claim}><div className={s.claimHead}><b>@{t.handle}</b>{t.likes!=null&&<small>{t.likes} likes</small>}</div><p>{t.text}</p><small>Published {stamp(t.publishedAt)} · {t.receiptKind==="archive"?"First retained":t.receiptKind==="cache"?"Cache receipt":"Report receipt"} {stamp(t.receivedAt)}</small></article>;}

