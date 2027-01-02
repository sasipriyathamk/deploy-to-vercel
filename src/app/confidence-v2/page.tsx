import Link from "next/link";
import {sql} from "drizzle-orm";
import {getDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {Search,Filter,ArrowLeft,ArrowRight} from "lucide-react";
import {modelContexts,type ModelContext} from "@/lib/ui/model-context";
import {freshV2} from "@/lib/ui/model-context-pure";
import {ModelNavigation,ModelEntryStrip} from "@/components/ui/model-navigation";
import {TokenIdentity} from "@/components/ui/token-identity";
import "./v2.css";
export const dynamic="force-dynamic";
export const metadata={title:"Confidence V2 · Keel"};
type Row={mint:string;symbol:string|null;name:string|null;image_url:string|null;mc:number;liq:number|null;v1:number|null;score:number;evidence:number;label:string;evaluated_at:string;quote_at:string;total?:number;details:{revision?:string;parts:Record<string,number>;inputs:{holders:number|null;walletCount:number;theses:number|null;bundler:number|null};retention:number|null;drawdown:number|null;lockMc:number|null;lifecycle:string}};
type Stat={band:string;n:number;mature:number;covered:number;doubles:number;down:number};
const usd=(n:number|null)=>n==null?"—":"$"+Math.round(n).toLocaleString("en-US");
const pct=(n:number|null)=>n==null?"—":Math.round(n*100)+"%";
const time=(d:string)=>new Date(d).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
export default async function ConfidenceV2({searchParams}:{searchParams:Promise<{mint?:string;q?:string;label?:string;phase?:string;fresh?:string;min?:string;band?:string;sort?:string;page?:string;entry?:string}>}){
 const sp=await searchParams,{mint}=sp;const selected=mint&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)?mint:null;
 const now=Date.now(),q=typeof sp.q==="string"?sp.q.trim().slice(0,100):"",label=typeof sp.label==="string"?sp.label.slice(0,80):"",phase=typeof sp.phase==="string"?sp.phase.slice(0,80):"",fresh=sp.fresh==="yes"?"yes":sp.fresh==="stale"?"stale":"",min=["65","75","85"].includes(sp.min??"")?sp.min!:"",band=["low","mid","high"].includes(sp.band??"")?sp.band!:"",entry=["lock","alert","watch","setup"].includes(sp.entry??"")?sp.entry!:"",sort=["score","evidence","mc","new"].includes(sp.sort??"")?sp.sort!:"new",page=Math.max(1,Math.min(1000,Math.floor(Number(sp.page)||1)));
 const params=(change:Record<string,string>)=>"/confidence-v2?"+new URLSearchParams(Object.entries({...{q,label,phase,fresh,min,band,sort,entry},...change}).filter(([,v])=>v!=="")).toString();
 const order=sort==="score"?sql`l.score DESC,l.evidence DESC`:sort==="evidence"?sql`l.evidence DESC,l.score DESC`:sort==="mc"?sql`l.mc DESC`:sql`l.quote_at DESC`;
 const entryFilter=entry==="lock"?sql`AND EXISTS(SELECT 1 FROM conf80_locks c WHERE c.mint=l.mint)`:entry==="alert"?sql`AND EXISTS(SELECT 1 FROM keel_entry_signals_v1 a WHERE a.mint=l.mint)`:entry==="watch"?sql`AND EXISTS(SELECT 1 FROM keel_confidence_v2 w WHERE w.mint=l.mint AND w.label='Conviction watch' AND w.details->>'revision'='2.1')`:entry==="setup"?sql`AND EXISTS(SELECT 1 FROM keel_lifecycle_research j WHERE j.mint=l.mint AND j.model IN ('breakout','recovery','lock-review'))`:sql``;
 const mcBand=band==="low"?sql`AND l.mc BETWEEN 11000 AND 100000`:band==="mid"?sql`AND l.mc>100000 AND l.mc<=1000000`:band==="high"?sql`AND l.mc>1000000 AND l.mc<=15000000`:sql``;
 let rows:Row[]=[],stats:Stat[]=[],err=false,contexts:Record<string,ModelContext>={},contextError=false,facets:{label:string;n:number;recent:number}[]=[],phases:string[]=[];
 let lifecycle:{model:string;n:number;mature:number;covered:number;doubles:number;down:number}[]=[],lifecycleError=false;
 try{
 const db=await getDb();
 const latest=sql`SELECT DISTINCT ON(mint) * FROM keel_confidence_v2 WHERE evaluated_at>=now()-interval '24 hours' ORDER BY mint,bucket DESC`;
 rows=selected?asRows<Row>(await db.execute(sql`SELECT l.*,t.symbol,t.name,t.image_url FROM keel_confidence_v2 l JOIN tokens t USING(mint) WHERE l.mint=${selected} ORDER BY l.bucket DESC LIMIT 48`)):asRows<Row>(await db.execute(sql`WITH latest AS (${latest})
 SELECT l.*,t.symbol,t.name,t.image_url,count(*) OVER()::int total FROM latest l JOIN tokens t USING(mint)
 WHERE true ${q?sql`AND (strpos(lower(l.mint),lower(${q}))>0 OR strpos(lower(coalesce(t.symbol,'')),lower(${q}))>0 OR strpos(lower(coalesce(t.name,'')),lower(${q}))>0)`:sql``}
 ${label?sql`AND l.label=${label}`:sql``} ${phase?sql`AND l.details->>'lifecycle'=${phase}`:sql``}
 ${fresh==="yes"?sql`AND l.quote_at BETWEEN now()-interval '20 minutes' AND now()`:fresh==="stale"?sql`AND NOT(l.quote_at BETWEEN now()-interval '20 minutes' AND now())`:sql``}
 ${min?sql`AND l.score>=${Number(min)}`:sql``} ${mcBand} ${entryFilter}
 ORDER BY ${order},l.mint LIMIT 36 OFFSET ${(page-1)*36}`));
 try{contexts=await modelContexts(db,rows.map(r=>r.mint))}catch{contextError=true}
 if(!selected){
 facets=asRows(await db.execute(sql`WITH latest AS (${latest}) SELECT label,count(*)::int n,count(*) FILTER(WHERE quote_at BETWEEN now()-interval '20 minutes' AND now())::int recent FROM latest GROUP BY label ORDER BY n DESC`));
 phases=asRows<{phase:string}>(await db.execute(sql`WITH latest AS (${latest}) SELECT DISTINCT details->>'lifecycle' phase FROM latest WHERE details->>'lifecycle' IS NOT NULL ORDER BY 1`)).map(r=>r.phase);
 }
 stats=asRows<Stat>(await db.execute(sql`WITH baseline AS (SELECT DISTINCT ON(mint) mint,evaluated_at,mc,quote_at,v1,score,label FROM keel_confidence_v2 WHERE evaluated_at>=now()-interval '14 days' AND mc BETWEEN 11000 AND 15000000 AND details->>'revision'='2.1' ORDER BY mint,bucket),
 outcomes AS (SELECT b.*,f.hit,f.low,f.last_at,f.n FROM baseline b LEFT JOIN LATERAL (SELECT max(v.mc)/b.mc hit,min(v.mc)/b.mc low,max(v.quote_at) last_at,count(DISTINCT v.quote_at) n FROM keel_confidence_v2 v WHERE v.mint=b.mint AND v.evaluated_at>b.evaluated_at AND v.quote_at>b.evaluated_at AND v.quote_at<=b.evaluated_at+interval '24 hours' AND v.evaluated_at<=b.evaluated_at+interval '25 hours' AND v.details->>'revision'='2.1') f ON true),
 bands AS (SELECT o.*,band FROM outcomes o CROSS JOIN LATERAL (VALUES ('All sampled'),(CASE WHEN v1>=85 THEN 'V1 ≥85' END),(CASE WHEN label='Conviction watch' THEN 'V2 conviction' END)) v(band) WHERE band IS NOT NULL)
 SELECT band,count(*)::int n,count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours')::int mature,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4)::int covered,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4 AND hit>=2)::int doubles,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4 AND low<=.7)::int down FROM bands GROUP BY band`));
  // Only promptly journaled, unique mint/model entries qualify for prospective analysis.
 try{lifecycle=asRows(await db.execute(sql`WITH first AS (
 SELECT DISTINCT ON(mint,model) mint,model,observed_at,evaluated_at,mc,facts FROM keel_lifecycle_research
 WHERE evaluated_at>=now()-interval '7 days' AND evaluated_at BETWEEN observed_at AND observed_at+interval '15 minutes' AND facts->>'revision'='lifecycle-v1' AND model IN ('breakout','recovery','lock-review') ORDER BY mint,model,observed_at),
 sample AS (SELECT a.*,f.n,f.last_at,f.high,f.low FROM first a LEFT JOIN LATERAL (
 SELECT count(*) n,max(at) last_at,max(mc) high,min(mc) low FROM (
 SELECT s.observed_at at,s.mcap_usd mc FROM token_score_history s WHERE a.model!='lock-review' AND s.mint=a.mint AND s.source='rank' AND s.observed_at>a.evaluated_at AND s.observed_at<=a.observed_at+interval '2 hours' AND s.mcap_usd>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=s.mint AND q.observed_at=s.observed_at)
 UNION ALL
 SELECT o.observed_at,(o.receipt#>>'{fields,mc}')::float8 FROM keel_entry_observations o WHERE a.model='lock-review' AND o.mint=a.mint AND o.pool=a.facts#>>'{facts,current,venue}' AND o.observed_at>a.evaluated_at AND o.observed_at<=a.observed_at+interval '2 hours' AND o.receipt->>'status'='valid' AND o.receipt->>'source'='dexscreener' AND o.receipt->>'capOrigin'='dexscreener.marketCap' AND o.receipt->>'mint'=o.mint AND o.receipt->>'baseMint'=o.mint AND o.receipt->>'pool'=o.pool AND o.checked_at>=o.observed_at AND o.checked_at<=now() AND (o.receipt#>>'{fields,mc}')::float8>0 AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=o.mint AND q.observed_at=o.observed_at)
 ) p) f ON true)
 SELECT model,count(*)::int n,count(*) FILTER(WHERE observed_at<=now()-interval '2 hours')::int mature,
 count(*) FILTER(WHERE observed_at<=now()-interval '2 hours' AND n>=3 AND last_at>=observed_at+interval '100 minutes')::int covered,
 count(*) FILTER(WHERE observed_at<=now()-interval '2 hours' AND n>=3 AND last_at>=observed_at+interval '100 minutes' AND high>=2*mc)::int doubles,
 count(*) FILTER(WHERE observed_at<=now()-interval '2 hours' AND n>=3 AND last_at>=observed_at+interval '100 minutes' AND low<=.7*mc)::int down FROM sample GROUP BY model`));}catch{lifecycleError=true;}
 }catch{err=true}
 return <main className="v2-shell">
 <header className="v2-head"><div><span className="v2-tag">LIVE SHADOW RESEARCH</span><h1>Confidence V2</h1><p>Lifecycle quality, evidence completeness and historical outcomes. Existing locks and alerts are unchanged.</p></div><Link href="/scores">Entry signals ↗</Link></header>
 {err?<p role="alert">Snapshot unavailable. No scores assumed.</p>:<>
 {!selected&&<section className="v2-metrics">{[["Assessed in 24h",facets.reduce((a,b)=>a+b.n,0),""],["Conviction watch (24h)",facets.find(f=>f.label==="Conviction watch")?.n??0,"Conviction watch"],["Evidence pending",facets.find(f=>f.label==="Evidence pending")?.n??0,"Evidence pending"],["Recent quotes",facets.reduce((a,b)=>a+b.recent,0),"#fresh"]].map(([k,v,l])=><Link prefetch={false} href={params(l==="#fresh"?{fresh:"yes",label:"",q:"",phase:"",min:"",band:"",entry:""}:{label:String(l),fresh:"",q:"",phase:"",min:"",band:"",entry:""})} key={k}><span>{k}</span><strong>{v}</strong></Link>)}</section>}
 <section className="v2-panel"><h2>{selected?"Token score history":"Token research board"}</h2>{selected&&<Link href="/confidence-v2">Back to all tokens</Link>}
 {!selected&&<><div className="v2-labelbar" aria-label="Labels across the full 24-hour cohort"><Link aria-current={!label?"true":undefined} href={params({label:""})}>All · {facets.reduce((a,b)=>a+b.n,0)}</Link>{facets.map(f=><Link prefetch={false} aria-current={label===f.label?"true":undefined} href={params({label:f.label})} key={f.label}>{f.label} · {f.n}</Link>)}</div>
 <form className="v2-filters" action="/confidence-v2">
 <label><Search size={15}/> Search<input name="q" defaultValue={q} placeholder="Name, symbol or mint"/></label>
 <label>Model label<select name="label" defaultValue={label}><option value="">All labels</option>{facets.map(f=><option key={f.label}>{f.label}</option>)}</select></label>
 <label>Lifecycle<select name="phase" defaultValue={phase}><option value="">All phases</option>{phases.map(v=><option key={v}>{v}</option>)}</select></label>
 <label>Quote freshness<select name="fresh" defaultValue={fresh}><option value="">All</option><option value="yes">Recent · ≤20m</option><option value="stale">Stale</option></select></label>
 <label>V2 score<select name="min" defaultValue={min}><option value="">Any score</option>{["65","75","85"].map(v=><option key={v} value={v}>{v}+</option>)}</select></label>
 <label>Observed MC<select name="band" defaultValue={band}><option value="">All MC</option><option value="low">$11K–$100K</option><option value="mid">$100K–$1M</option><option value="high">$1M–$15M</option></select></label>
 <label>Entry history<select name="entry" defaultValue={entry}><option value="">Any</option><option value="lock">V1 lock</option><option value="alert">Actual alert</option><option value="watch">V2 conviction watch</option><option value="setup">Lifecycle journaled watch</option></select></label>
 <label>Sort<select name="sort" defaultValue={sort}><option value="new">Newest quote</option><option value="score">V2 score</option><option value="evidence">Evidence coverage</option><option value="mc">MC high to low</option></select></label><button type="submit"><Filter size={15}/> Apply</button><Link href="/confidence-v2">Reset</Link></form></>}
 <p>{selected?"Up to 48 stored assessments. Entry context below each card is the latest per-token journal, not historical at the card timestamp.":`${rows[0]?.total??0} matches · latest per mint in 24h · 36 per page. Research watches are not alerts or trade fills.`}</p>
 {contextError&&<p role="status">Cross-model history unavailable; scores still shown.</p>}
 {!rows.length?<p>{selected?"No stored assessments for this token.":"No matching assessments. Reset filters or return to page 1."}</p>:<div className="v2-list">{rows.map(r=>{const recent=freshV2(r.quote_at,now),qualified=r.details.revision==="2.1"&&r.label==="Conviction watch";return <article className="v2-token" key={r.mint+String(r.evaluated_at)}><div className="v2-line"><Link prefetch={false} href={"/tokens/"+r.mint}><TokenIdentity row={r} size={40}/></Link><span className={"v2-pill "+(qualified&&recent?"v2-green":r.label==="Risk veto"?"v2-risk":"")}>{r.details.revision==="2.1"?(recent?r.label:"Historical · "+r.label):"V2.0 pilot · "+r.label}</span></div>
 <div className="mn-labels"><span className="mn-chip" data-tone={recent?"good":"warn"}>{recent?"Recent quote":"Stale quote"}</span><span className="mn-chip">{r.details.lifecycle}</span></div>
 <div className="v2-scores"><div><small>V2 quality</small><b>{r.score}<small>/100</small></b></div><div><small>Stored V1 confidence</small><b>{r.v1??"—"}</b></div><div><small>Evidence coverage</small><b>{r.evidence}%</b></div><div><small>Observed MC / liquidity</small><b>{usd(r.mc)} / {usd(r.liq)}</b></div></div><div className="v2-line v2-muted"><span>Quote {time(r.quote_at)} IST</span><span>Scored {time(r.evaluated_at)} IST</span></div>
 <ModelEntryStrip context={contexts[r.mint]} now={now} showV2={false}/><ModelNavigation mint={r.mint}/>
 <details><summary>Evidence and score breakdown</summary><div className="v2-facts"><span>Holder retention <b>{pct(r.details.retention)}</b></span><span>Drawdown <b>{pct(r.details.drawdown)}</b></span><span>Holders <b>{r.details.inputs.holders??"—"}</b></span><span>Tracked buyers (6h) <b>{r.details.inputs.walletCount}</b></span><span>Theses (24h) <b>{r.details.inputs.theses??"—"}</b></span><span>Bundler share <b>{pct(r.details.inputs.bundler)}</b></span></div><div className="v2-parts">{Object.entries(r.details.parts).map(([k,v])=><span key={k}>{k} <b>{v.toFixed(1)}</b></span>)}</div></details></article>})}</div>}
 {!selected&&<div className="v2-pages">{page>1&&<Link href={params({page:String(page-1)})}><ArrowLeft size={15}/> Previous</Link>}<span>Page {page}</span>{page*36<(rows[0]?.total??0)&&<Link href={params({page:String(page+1)})}>Next <ArrowRight size={15}/></Link>}</div>}</section>
 <details className="v2-panel"><summary>24-hour model comparison</summary><p>V2.1 only. First evaluated snapshot per mint. Groups overlap. 24h outcomes require ≥4 distinct quotes after the evaluation and a quote ≥20h after baseline. Unobserved outcomes remain unknown.</p><div className="v2-scroll"><table><thead><tr>{["Group","Enrolled","24h elapsed","Measured","Observed 2×","30% downside"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{stats.map(s=><tr key={s.band}><td>{s.band}</td><td>{s.n}</td><td>{s.mature}</td><td>{s.covered}</td><td>{s.covered? s.doubles+"/"+s.covered:"Pending"}</td><td>{s.covered?s.down+"/"+s.covered:"Pending"}</td></tr>)}</tbody></table></div></details>
 <details className="v2-panel"><summary>Lifecycle setup study · prospective</summary><p>First watch per token and setup in the last seven days, journaled within 15 minutes. Later observations must occur after journaling. Two-hour outcomes require three samples and a quote at least 100 minutes after setup; these are sampled MC comparisons, not fills. Historical replay is excluded.</p>{lifecycleError?<p>Lifecycle journal unavailable.</p>:!lifecycle.length?<p>Waiting for new qualifying watches.</p>:<div className="v2-scroll"><table><thead><tr>{["Setup","Enrolled","2h elapsed","Measured","Observed 2×","30% downside"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{lifecycle.map(s=><tr key={s.model}><td>{s.model}</td><td>{s.n}</td><td>{s.mature}</td><td>{s.covered}</td><td>{s.covered?s.doubles+"/"+s.covered:"Pending"}</td><td>{s.covered?s.down+"/"+s.covered:"Pending"}</td></tr>)}</tbody></table></div>}</details>
 </>}
 <details className="v2-panel"><summary>Research case · DIABLO</summary><p>January 1, 2027 · observed in KEEL's historical snapshots. These are research reference points, not retroactive V2 signals.</p><div className="v2-metrics">{[["First capture","$13K"],["Pre-migration watch","$33K"],["Lock","$94.7K"],["Actual alert","$181.7K"],["Second-wave low","$80K"],["Observed peak","$732K"]].map(([k,v])=><div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div><p>Holders 92 → 141 → 699 around migration; liquidity $8.4K → $15.3K → $27.4K. Later, price fell ~55% while the reported holder base fell ~11%. These are the features V2 now records.</p><Link href="/tokens/A6oPdSiPfooesLHUaf6q5dc6Zssri7nFoGhNrYL2pump">Open DIABLO timeline ↗</Link></details>
 </main>
}
