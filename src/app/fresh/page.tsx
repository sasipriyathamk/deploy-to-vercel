import { CodexLink } from "@/components/ui/codex-link";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/index";
import { classifySurvival } from "@/lib/ui/fresh-survival-logic";
import { loadFreshSurvival } from "@/lib/ui/fresh-survival";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { AutoRefresh } from "@/components/ui/auto-refresh";
import { Stat } from "@/components/ui/bits";
import { istDateTime,usd } from "@/lib/ui/format";
import styles from "./fresh.module.css";

export const dynamic="force-dynamic";
export const runtime="nodejs";
export const metadata={title:"Keel · Fresh"};
const read=unstable_cache(async()=>{
 const db=await getDb(),now=Date.now();
 return {now,all:await loadFreshSurvival(db,now)};
},["fresh-lifecycle-v5-observation-time"],{revalidate:15});
type Row=Awaited<ReturnType<typeof loadFreshSurvival>>[number];
const states=["on curve","cooling","recovered","expansion","holding","weak","below $5K","stale observation","insufficient data","migration unknown","entry conflict","entry unverified"];
const stamp=(v:number|null)=>v==null?"—":istDateTime(v);
const x=(v:number|null)=>v==null?"—":v.toFixed(2)+"x";
const ratio=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?a/b:null;
const pct=(v:number|null)=>v==null?"—":v.toFixed(1)+"%";
const age=(a:number|null,b:number|null)=>a==null||b==null||a<b?"—":Math.round((a-b)/60000)+"m";
const livePrice=(v:number|null)=>v==null?"—":"$"+v.toPrecision(5);
const levels=[2,5,10,15,30,50];
const tone=(s:string)=>["recovered","expansion"].includes(s)?styles.green:["below $5K","entry conflict"].includes(s)?styles.red:["cooling","weak"].includes(s)?styles.amber:styles.blue;
const bands=[["under 11K",0,11000],["11–18K",11000,18000],["18–25K",18000,25000],["25–50K",25000,50000],["50K+",50000,Infinity]] as const;
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)?v:null;
function Metric({label,value,extra}:{label:string;value:React.ReactNode;extra?:React.ReactNode}){return <div className={styles.metric}><small>{label}</small><strong>{value}</strong>{extra!=null&&<span>{extra}</span>}</div>}
function research(rows:Row[]){
 const defs:{label:string;match:(r:Row)=>boolean}[]=[
 ...bands.map(([label,min,max])=>({label:"Entry MC "+label,match:(r:Row)=>r.entryMc!=null&&r.entryMc>=min&&r.entryMc<max})),
 {label:"Entry liquidity ≥ $5K",match:r=>r.entryLiq!=null&&r.entryLiq>=5000},
 {label:"Entry liquidity below $5K",match:r=>r.entryLiq!=null&&r.entryLiq<5000},
 {label:"Pre-lock buys > sells (5m)",match:r=>{const a=num(r.entrySnapshot?.buysM5),b=num(r.entrySnapshot?.sellsM5);return a!=null&&b!=null&&a>b}},
 {label:"Pre-lock buys ≤ sells (5m)",match:r=>{const a=num(r.entrySnapshot?.buysM5),b=num(r.entrySnapshot?.sellsM5);return a!=null&&b!=null&&a<=b}},
 ];
 return defs.map(d=>({label:d.label,rows:rows.filter(d.match)}));
}
export default async function FreshPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const [params,cache]=await Promise.all([searchParams,read()]);
 // Cached data may be returned after a failed revalidation. Never use its build time as the current clock.
 const now=Date.now(), all=cache.all.map(r=>({...r,state:classifySurvival({...r,now})}));
 const delayed=now-cache.now>120_000;
 const p=Object.fromEntries(Object.entries(params).map(([key,v])=>[key,Array.isArray(v)?v[0]:v]));
 const migration=(r:Row)=>r.entry==="verified curve"&&r.poolAt!=null&&r.poolAt>=r.lockAt;
 const verified=all.filter(r=>r.entry==="verified curve");
 // Ledger is newest first. The last entry for each mint is its earliest verified lock.
 const unique=Array.from(new Map(verified.map(r=>[r.mint,r])).values());
 const cohort=unique.filter(r=>r.peakX!=null);
 const rows=all.filter(r=>
 (!p.history||p.history==="all"||(p.history==="reclaim"?migration(r)&&r.reclaimAt!=null:r.revivedAt!=null))&&
 (!p.state||p.state==="all"||r.state===p.state)&&(!p.conf||Number(p.conf)===0||(r.confidence??0)>=Number(p.conf))&&
 (!p.stage||p.stage==="all"||(p.stage==="migrated"?migration(r):r.state==="on curve"))&&
 (!p.peak||p.peak==="all"||(r.peakX!=null&&r.peakX>=Number(p.peak)))&&
 (!p.gain||p.gain==="all"||(r.peakX!=null&&(p.gain==="1.3"?r.peakX>=1.3&&r.peakX<1.6:p.gain==="1.6"?r.peakX>=1.6&&r.peakX<2:r.peakX>=2)))&&
 (!p.mc||p.mc==="all"||bands.some(([name,min,max])=>p.mc===name&&r.entryMc!=null&&r.entryMc>=min&&r.entryMc<max))&&
 (!p.q||r.symbol.toLowerCase().includes(p.q.toLowerCase())||r.mint.includes(p.q))&&
 (!(p.hit2x==="1"||p.status==="win")||(r.peakX??0)>=2)
 ).sort((a,b)=>p.sort==="new"?b.lockAt-a.lockAt:p.sort==="mc"?(b.currentMc??0)-(a.currentMc??0):p.sort==="dd"?(b.dd60??-1)-(a.dd60??-1):(b.peakX??0)-(a.peakX??0));
 const page=Math.max(1,Math.floor(Number(p.page)||1)),pages=Math.max(1,Math.ceil(rows.length/40)),current=Math.min(page,pages);
 const shown=rows.slice((current-1)*40,current*40);
 const href=(over:Record<string,string>)=>"/fresh?"+new URLSearchParams(Object.entries({...p,...over}).filter((e):e is [string,string]=>typeof e[1]==="string")).toString();
 return <Shell current="fresh"><AutoRefresh seconds={15}/>
 <div className="page-h"><h1>Fresh Tokens</h1><p className="dim">From first curve lock to migration, cooling, recovery and long-running peaks.</p><span className={styles.live}>Auto-refresh 15s · snapshot {stamp(cache.now)} IST</span></div>
 {delayed&&<p className="note" role="status">Cached lifecycle snapshot delayed ({age(now,cache.now)} old). Quote ages use current time; stale observations are not fresh market evidence.</p>}
 <section className="stats"><Stat label="Lock sessions" value={all.length} sub="Permanent Fresh ledger"/><Stat label="Verified curve" value={verified.length} sub={all.length-verified.length+" conflicts / unknown"}/><Stat label="Post-lock migrated" value={verified.filter(migration).length} sub="Observed PumpSwap pool"/><Stat label="Recovered / expanding now" value={verified.filter(r=>["recovered","expansion"].includes(r.state)).length} sub="Pool quote within 2h"/><Stat label="Ever reclaimed pool MC" value={verified.filter(r=>migration(r)&&r.reclaimAt!=null).length} sub="After a first-hour dip"/>
 <Stat label="Ever regained $5K" value={all.filter(r=>r.revivedAt!=null).length} sub="After a lower sample"/>
 <Stat label="Stale pool quotes" value={verified.filter(r=>r.state==="stale observation").length} sub="Over 2h old"/>
 <Stat label="Last seen below $5K" value={all.filter(r=>r.currentMc!=null&&r.currentMc<5000).length} sub="Latest recorded quote"/></section>
 <div className={styles.milestones}>{levels.map(l=><Link className={styles.mile} href={href({peak:String(l),page:"1"})} key={l}><small>{l}x+ peak</small><b>{cohort.filter(r=>(r.peakX??0)>=l).length}</b></Link>)}</div>
 <p className="note">Milestones count first verified lock per mint with a known peak. Cumulative, not exclusive. Archived sessions remain in the ledger. Live quotes are sampled, not a continuous trade feed.</p>
 <form action="/fresh" className={styles.filters}>
 <label>Token<input name="q" placeholder="Symbol or mint" defaultValue={p.q??""}/></label>
 <label>Stage<select name="stage" defaultValue={p.stage??"all"}><option value="all">All stages</option><option value="curve">On curve</option><option value="migrated">Migrated</option></select></label>
 <label>State<select name="state" defaultValue={p.state??"all"}><option value="all">All states</option>{states.map(v=><option key={v}>{v}</option>)}</select></label>
 <label>History<select name="history" defaultValue={p.history??"all"}><option value="all">Any history</option><option value="reclaim">Reclaimed pool MC</option><option value="revival">Regained $5K</option></select></label>
 <label>Confidence<select name="conf" defaultValue={p.conf??"0"}>{[0,80,85,90,95].map(v=><option value={v} key={v}>{v?v+"+":"Any"}</option>)}</select></label>
 <label>Entry MC<select name="mc" defaultValue={p.mc??"all"}><option value="all">Any</option>{bands.map(([v])=><option key={v}>{v}</option>)}</select></label>
 <label>Peak milestone<select name="peak" defaultValue={p.peak??"all"}><option value="all">Any</option>{levels.map(v=><option value={v} key={v}>{v}x+</option>)}</select></label>
 <label>Peak gain band<select name="gain" defaultValue={p.gain??"all"}><option value="all">Any</option><option value="1.3">30–60%</option><option value="1.6">60–100%</option><option value="2">2x+</option></select></label>
 <label>Sort<select name="sort" defaultValue={p.sort??"peak"}><option value="peak">Highest peak</option><option value="new">Newest lock</option><option value="mc">Current MC</option><option value="dd">Cooling drawdown</option></select></label>
 <button type="submit">Apply filters</button><Link href="/fresh">Reset</Link>
 </form>
 <details className={styles.research}><summary>Runner research · compare pre-lock factors ({cohort.length} unique verified entries)</summary><div className={styles.scroll}><table><thead><tr><th>Factor</th><th>Known entries</th><th>2x+</th><th>10x+</th><th>15x+</th><th>2x rate</th></tr></thead><tbody>{research(cohort).map(g=><tr key={g.label}><td>{g.label}</td><td>{g.rows.length}</td>{[2,10,15].map(v=><td key={v}>{g.rows.filter(r=>(r.peakX??0)>=v).length}</td>)}<td>{g.rows.length?Math.round(100*g.rows.filter(r=>(r.peakX??0)>=2).length/g.rows.length)+"%":"—"}</td></tr>)}</tbody></table></div><p className="note">Observed outcomes only, including immature entries. Missing metrics are excluded from each factor; groups overlap. No causal or predictive claim.</p></details>
 <p className="note">Showing {shown.length} of {rows.length} matching sessions · expand a token to inspect the full lifecycle and recent source logs.</p>
 <div className={styles.list}>{shown.map(r=><article className={styles.token} key={r.mint+":"+r.lockAt}>
 <div className={styles.top}><Link prefetch={false} className={styles.identity} href={"/tokens/"+r.mint}><Avatar src={r.imageUrl} label={r.symbol} size={36}/><span><strong>{r.symbol}</strong><small>{r.mint.slice(0,8)}… · {r.confidence??"—"} conf</small></span></Link><span className={tone(r.state)}>{r.state}</span><span className={styles.peak}>{x(r.peakX)}<small>lock peak</small></span></div>
 <div className={styles.metrics}><Metric label="Lock MC" value={usd(r.entryMc)} extra={stamp(r.lockAt)}/><Metric label="Latest MC" value={usd(r.currentMc)} extra={r.currentAt==null?"No quote":stamp(r.currentAt)+" · "+age(now,r.currentAt)+" ago"}/><Metric label="Latest price" value={livePrice(r.currentPrice)} extra={x(r.currentPrice!=null&&r.entryPrice?ratio(r.currentPrice,r.entryPrice):ratio(r.currentMc,r.entryMc))+" from lock"}/><Metric label="Migration MC" value={usd(r.base)} extra={age(r.poolAt,r.lockAt)+" from lock"}/><Metric label="Cooling drawdown" value={pct(r.dd60)} extra={usd(r.low60)+" low"}/><Metric label="Post-migration peak" value={x(ratio(r.postPeak,r.base))} extra={usd(r.postPeak)}/></div>
 {(r.revivedAt!=null||migration(r))&&<div className={styles.history}>
 {r.revivedAt!=null&&<span>Regained $5K · {stamp(r.revivedAt)}</span>}
 {migration(r)&&r.reclaimAt!=null&&<span>Reclaimed pool MC · {stamp(r.reclaimAt)}</span>}
 {migration(r)&&<span className={r.state==="stale observation"?styles.amber:styles.blue}>Pool quote · {r.latestAt==null?"missing":stamp(r.latestAt)+" · "+age(now,r.latestAt)+" ago"}</span>}
 </div>}
 <details className={styles.details}><summary>Lifecycle & observation logs <span>{r.entry}</span></summary>
 <div className={styles.metrics}><Metric label="Entry evidence" value={r.entry}/><Metric label="Entry liquidity" value={usd(r.entryLiq)}/><Metric label="Pool created" value={stamp(r.poolAt)}/><Metric label="First pool quote" value={stamp(r.baseAt)} extra={r.source??"—"}/><Metric label="30m / 60m lows" value={usd(r.low30)+" / "+usd(r.low60)}/><Metric label="60m peak drawdown" value={pct(r.peakDD60)}/><Metric label="Coverage" value={r.n60+" quotes"} extra={age(r.coverageAt,r.baseAt)}/><Metric label="Reclaimed baseline" value={stamp(r.reclaimAt)} extra={age(r.reclaimAt,r.baseAt)}/><Metric label="Lock peak MC" value={usd(r.peakMc)} extra={stamp(r.peakAt)}/><Metric label="Latest quote" value={stamp(r.currentAt)}/></div>
 <div className={styles.links}><CodexLink mint={r.mint}/><a href={"https://gmgn.ai/sol/token/"+r.mint} target="_blank" rel="noreferrer">GMGN ↗</a><a href={"https://deepnets.ai/token/"+r.mint} target="_blank" rel="noreferrer">Deepnets ↗</a><Link prefetch={false} href={"/tokens/"+r.mint}>Token details ↗</Link></div>
 <div className={styles.scroll}><table><thead><tr><th>Recent observed (IST)</th><th>Source / DEX</th><th>MC</th><th>Price</th><th>Liquidity</th><th>Buys / sells</th></tr></thead><tbody>{r.samples.map((s,i)=><tr key={i}><td>{stamp(new Date(s.observed_at).getTime())}</td><td>{s.source} / {s.dex??"—"}</td><td>{usd(s.mc)}</td><td>{livePrice(s.price)}</td><td>{usd(s.liq)}</td><td>{s.buys??"—"} / {s.sells??"—"}</td></tr>)}</tbody></table>{!r.samples.length&&<p>No retained observations.</p>}</div>
 </details></article>)}</div>
 {!shown.length&&<div className="card empty">No matching Fresh sessions.</div>}
 <div className={styles.links}>{current>1&&<Link href={href({page:String(current-1)})}>← Previous</Link>}<span>Page {current} of {pages}</span>{current<pages&&<Link href={href({page:String(current+1)})}>Next →</Link>}</div>
 <p className="note">PumpSwap timestamps are provider evidence, not transaction proof. A 60-minute recovery classification requires at least three subsequent distinct readings spanning 45 minutes. No new provider calls from this page. Recovery events persist when pool quotes go stale. Retained Fresh locks remain eligible for bounded worker checks for up to 30 days, including below $5K.</p>
 </Shell>
}
