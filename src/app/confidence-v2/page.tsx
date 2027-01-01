import Link from "next/link";
import {sql} from "drizzle-orm";
import {getDb} from "@/lib/db";
import {asRows} from "@/lib/db/rows";
import {TokenIdentity} from "@/components/ui/token-identity";
import "./v2.css";
export const dynamic="force-dynamic";
export const metadata={title:"Confidence V2 · Keel"};
type Row={mint:string;symbol:string|null;name:string|null;image_url:string|null;mc:number;liq:number|null;v1:number|null;score:number;evidence:number;label:string;evaluated_at:string;details:{parts:Record<string,number>;inputs:{holders:number|null;walletCount:number;theses:number|null;bundler:number|null};retention:number|null;drawdown:number|null;lockMc:number|null;lifecycle:string}};
type Stat={band:string;n:number;mature:number;covered:number;doubles:number;down:number};
const usd=(n:number|null)=>n==null?"—":"$"+Intl.NumberFormat("en-US",{notation:"compact",maximumFractionDigits:1}).format(n);
const pct=(n:number|null)=>n==null?"—":Math.round(n*100)+"%";
const time=(d:string)=>new Date(d).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
export default async function ConfidenceV2({searchParams}:{searchParams:Promise<{mint?:string}>}){
 const {mint}=await searchParams;const selected=mint&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)?mint:null;
 let rows:Row[]=[],stats:Stat[]=[],err=false;
 try{
 const db=await getDb();
 rows=selected?asRows<Row>(await db.execute(sql`SELECT l.*,t.symbol,t.name,t.image_url FROM keel_confidence_v2 l JOIN tokens t USING(mint) WHERE l.mint=${selected} ORDER BY l.bucket DESC LIMIT 48`)):asRows<Row>(await db.execute(sql`WITH latest AS (SELECT DISTINCT ON(mint) * FROM keel_confidence_v2 WHERE evaluated_at>=now()-interval '24 hours' ORDER BY mint,bucket DESC)
 SELECT l.*,t.symbol,t.name,t.image_url FROM latest l JOIN tokens t USING(mint) ORDER BY (l.evaluated_at>=now()-interval '1 hour') DESC,l.score DESC,l.evidence DESC LIMIT 120`));
 stats=asRows<Stat>(await db.execute(sql`WITH baseline AS (SELECT DISTINCT ON(mint) mint,evaluated_at,mc,quote_at,v1,score,label FROM keel_confidence_v2 WHERE evaluated_at>=now()-interval '14 days' AND mc BETWEEN 11000 AND 15000000 ORDER BY mint,bucket),
 outcomes AS (SELECT b.*,f.hit,f.low,f.last_at,f.n FROM baseline b LEFT JOIN LATERAL (SELECT max(v.mc)/b.mc hit,min(v.mc)/b.mc low,max(v.quote_at) last_at,count(*) n FROM keel_confidence_v2 v WHERE v.mint=b.mint AND v.evaluated_at>b.evaluated_at AND v.quote_at>b.evaluated_at AND v.quote_at<=b.evaluated_at+interval '24 hours' AND v.evaluated_at<=b.evaluated_at+interval '25 hours') f ON true),
 bands AS (SELECT o.*,band FROM outcomes o CROSS JOIN LATERAL (VALUES ('All sampled'),(CASE WHEN v1>=85 THEN 'V1 ≥85' END),(CASE WHEN label='Conviction watch' THEN 'V2 conviction' END)) v(band) WHERE band IS NOT NULL)
 SELECT band,count(*)::int n,count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours')::int mature,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4)::int covered,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4 AND hit>=2)::int doubles,
 count(*) FILTER(WHERE evaluated_at<=now()-interval '24 hours' AND last_at>=evaluated_at+interval '20 hours' AND n>=4 AND low<=.7)::int down FROM bands GROUP BY band`));
 }catch{err=true}
 return <main className="v2-shell">
 <header className="v2-head"><div><span className="v2-tag">LIVE SHADOW RESEARCH</span><h1>Confidence V2</h1><p>Lifecycle quality, evidence completeness and historical outcomes. Existing locks and alerts are unchanged.</p></div><Link href="/scores">Entry signals ↗</Link></header>
 {err?<p role="alert">Snapshot unavailable. No scores assumed.</p>:<>
 <section className="v2-metrics">{[["Recent tokens",rows.length],["Conviction watch",rows.filter(r=>r.label==="Conviction watch"&&Date.now()-+new Date(r.evaluated_at)<3600000).length],["Fresh evidence",rows.filter(r=>r.evidence>=70&&Date.now()-+new Date(r.evaluated_at)<3600000).length],["Provider calls added",0]].map(([k,v])=><div key={k}><span>{k}</span><strong>{v}</strong></div>)}</section>
 <section className="v2-panel"><h2>24-hour model comparison</h2><p>First observed snapshot per mint. Groups overlap. 24h outcomes require ≥4 later samples and a quote ≥20h after baseline. Unobserved outcomes remain unknown.</p><div className="v2-scroll"><table><thead><tr>{["Group","Enrolled","24h elapsed","Measured","Observed 2×","30% downside"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{stats.map(s=><tr key={s.band}><td>{s.band}</td><td>{s.n}</td><td>{s.mature}</td><td>{s.covered}</td><td>{s.covered? s.doubles+"/"+s.covered:"Pending"}</td><td>{s.covered?s.down+"/"+s.covered:"Pending"}</td></tr>)}</tbody></table></div></section>
 <section className="v2-panel"><h2>{selected?"Token score history":"Live score journal"}</h2>{selected&&<Link href="/confidence-v2">Back to all tokens</Link>}<p>Newest per token in the last 24h, up to 120. Research threshold 65; incomplete or conflicting data is withheld. Cached provider evidence only.</p>{!rows.length?<p>Waiting for the next background scoring run.</p>:<div className="v2-list">{rows.map(r=><article className="v2-token" key={r.mint+String(r.evaluated_at)}><div className="v2-line"><Link href={"/tokens/"+r.mint}><TokenIdentity row={r} size={40}/></Link><span className={"v2-pill "+(r.label==="Conviction watch"?"v2-green":"")}>{r.label}</span></div><div className="v2-scores"><div><small>V2 quality</small><b>{r.score}<small>/100</small></b></div><div><small>V1 confidence</small><b>{r.v1??"—"}</b></div><div><small>Evidence coverage</small><b>{r.evidence}%</b></div><div><small>MC / liquidity</small><b>{usd(r.mc)} / {usd(r.liq)}</b></div></div><div className="v2-line v2-muted"><span>{r.details.lifecycle} · {time(r.evaluated_at)} IST {Date.now()-+new Date(r.evaluated_at)>3600000?" · STALE":""}</span><span>Lock {usd(r.details.lockMc)}</span></div><Link href={"/confidence-v2?mint="+r.mint}>Score history ↗</Link><details><summary>Evidence and score breakdown</summary><div className="v2-facts"><span>Holder retention <b>{pct(r.details.retention)}</b></span><span>Drawdown <b>{pct(r.details.drawdown)}</b></span><span>Holders <b>{r.details.inputs.holders??"—"}</b></span><span>Tracked buyers (6h) <b>{r.details.inputs.walletCount}</b></span><span>Theses (24h) <b>{r.details.inputs.theses??"—"}</b></span><span>Bundler share <b>{pct(r.details.inputs.bundler)}</b></span></div><div className="v2-parts">{Object.entries(r.details.parts).map(([k,v])=><span key={k}>{k} <b>{v.toFixed(1)}</b></span>)}</div></details></article>)}</div>}</section>
 </>}
 <section className="v2-panel"><h2>Research case · DIABLO</h2><p>January 1, 2027 · observed in KEEL's historical snapshots. These are research reference points, not retroactive V2 signals.</p><div className="v2-metrics">{[["First capture","$13K"],["Pre-migration watch","$33K"],["Lock","$94.7K"],["Actual alert","$181.7K"],["Second-wave low","$80K"],["Observed peak","$732K"]].map(([k,v])=><div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div><p>Holders 92 → 141 → 699 around migration; liquidity $8.4K → $15.3K → $27.4K. Later, price fell ~55% while the reported holder base fell ~11%. These are the features V2 now records.</p><Link href="/tokens/A6oPdSiPfooesLHUaf6q5dc6Zssri7nFoGhNrYL2pump">Open DIABLO timeline ↗</Link></section>
 </main>
}
