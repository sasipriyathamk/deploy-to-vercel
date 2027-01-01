import Link from "next/link";
import type {Research} from "@/lib/lifecycle-research/store";
import type {Finding} from "@/lib/lifecycle-research/model";
import {istDateTime,usd,xs} from "@/lib/ui/format";
import "./lifecycle-research.css";

type Anchor={at:number;mc:number|null;title:string;note:string};
const exact=(n:number|null|undefined)=>n==null?"—":"$"+Math.round(n).toLocaleString("en-US");
const percent=(n:number|null)=>n==null?"—":(100*n).toFixed(1)+"%";
function Observation({e}:{e:Research["events"][number]}){
 const f=e.facts,c=f.current,p=f.prior;
 return <article className="lr-observation">
 <div className="lr-row"><div><span className="lr-label">{e.hypothetical?"Hypothetical watch":"Lifecycle observation"}</span><h3>{e.title}</h3><small>{istDateTime(e.at)} IST · {c.source==="rank"?"GMGN rank":"Dexscreener pool"}</small></div><div className="lr-price"><strong>{exact(e.mc)}</strong><small>{e.model==="correction"?"Correction severity":e.model==="migration"?"Migration evidence":"Setup strength"} {e.score}/100</small></div></div>
 <div className="lr-metrics"><span>Liquidity<b>{p?.liq!=null?usd(p.liq)+" → ":""}{usd(c.liq)}</b></span><span>Holders<b>{p?.holders!=null?p.holders+" → ":""}{c.holders??"—"}</b></span><span>Buy pressure<b>{percent(c.buyShare)}</b></span><span>Stored confidence<b>{c.confidence??"—"}</b></span></div>
 {e.model==="recovery"&&<p>Holder retention {percent(f.holderRetention)} · current drawdown {percent(f.drawdown)}.</p>}
 {e.model==="migration"&&<p>Observed venue transition {p?.venue??"—"} → {c.venue??"—"}.</p>}
 {c.bundler!=null&&c.bundler>=.4&&<p className="lr-warning">Crowded activity: reported bundler share {percent(c.bundler)}.</p>}
 <details><summary>Decision evidence &amp; observed outcome</summary><ul className="lr-checks">{e.rules.map(r=><li key={r.name}><span>{r.name}</span><b className={r.pass?"lr-pass":"lr-warning"}>{r.value}</b></li>)}</ul>
 <p>{e.journalAt?("Journal evaluated "+istDateTime(e.journalAt)+" IST"):"Historical replay · evaluated today using only earlier snapshots"}</p>
 {e.hypothetical&&<div className="lr-metrics"><span>Next observed MC<b>{usd(e.nextMc)}</b><small>{e.nextAt?Math.round((e.nextAt-e.at)/60000)+" min later":"Not observed"}</small></span><span>Observed 2h peak<b>{e.peak2h!=null?xs(e.peak2h/e.mc):"—"}</b></span><span>Observed 2h low<b>{e.low2h!=null?xs(e.low2h/e.mc):"—"}</b></span><span>Later samples<b>{e.samples2h}</b></span></div>}
 </details></article>
}
export function LifecycleResearchPanel({data,mint,anchors}:{data:Research|null;mint:string;anchors:Anchor[]}){
 if(!data)return <section className="card pad"><h2>Lifecycle research</h2><p className="dim">Evidence unavailable. No hypothetical entry assumed.</p></section>;
 const events=data.events,firstBreak=events.find(x=>x.model==="breakout"),firstLock=events.find(x=>x.model==="lock-review"),firstByModel=new Map<Finding["model"],typeof events[number]>();
 for(const e of events)if(!firstByModel.has(e.model))firstByModel.set(e.model,e);
 const picked=new Map([...firstByModel.values(),...events.slice(-4)].map(e=>[e.model+":"+e.at,e]));
 const timeline=[...Array.from(picked.values()).map(e=>({at:e.at,e,anchor:null as Anchor|null})),...anchors.filter(a=>a.at>0&&a.mc!=null).map(anchor=>({at:anchor.at,e:null as typeof events[number]|null,anchor}))].sort((a,b)=>a.at-b.at);
 return <section className="card pad lr-panel">
 <div className="lr-row"><div><span className="lr-label">Independent research · observation-only</span><h2>Lifecycle &amp; hypothetical entries</h2></div><Link href={"/confidence-v2?mint="+mint}>V2 history ↗</Link></div>
 <p className="lr-muted">Research watches are reconstructed from timestamped snapshots. Setup strength measures the rule evidence, not a probability or a trade signal. Historical replay is not a live alert.</p>
 <div className="lr-anchors"><div><small>Early breakout watch</small><b>{exact(firstBreak?.mc)}</b><span>{firstBreak?istDateTime(firstBreak.at)+" · "+firstBreak.score+"/100":"No qualifying evidence"}</span></div><div><small>Lock review hypothesis</small><b>{exact(firstLock?.mc)}</b><span>{firstLock?istDateTime(firstLock.at)+" · "+firstLock.score+"/100":"No qualifying evidence"}</span></div><div><small>Actual entry signal</small><b>{exact(data.alert?.mc)}</b><span>{data.alert?istDateTime(data.alert.at)+" · "+data.alert.score+"/100":"No alert recorded"}</span></div><div><small>Latest V2 quality</small><b>{data.v2?data.v2.score+"/100":"—"}</b><span>{data.v2?data.v2.label+" · "+data.v2.evidence+"% coverage":"No V2 observation"}</span></div></div>
 {data.earlyLow&&<p className="lr-muted">Early GMGN observed low: <b>{exact(data.earlyLow.mc)}</b> · {istDateTime(data.earlyLow.at)} IST. First six hours of available rank history.</p>}
 {timeline.length?<div className="lr-timeline">{timeline.map((x,i)=>x.e?<Observation key={x.e.model+":"+x.at} e={x.e}/>:<div className="lr-anchor-event" key={x.anchor!.title+i}><span><b>{x.anchor!.title}</b><small>{istDateTime(x.at)} IST · {x.anchor!.note}</small></span><strong>{exact(x.anchor!.mc)}</strong></div>)}</div>:<p className="dim">No qualifying historical observations yet.</p>}
 {events.length>picked.size&&<details><summary>All {events.length} model observations</summary><div className="lr-timeline">{events.slice(-100).map(e=><Observation key={e.model+":"+e.at} e={e}/>)}</div>{events.length>100&&<small>Most recent 100 displayed.</small>}</details>}
 <small className="lr-muted">{data.rankCount} rank observations{data.truncated?" · earliest 1,200 used; newer journal events included":""}. A snapshot does not establish an executable fill. Outcomes are sampled, use provider-reported MC, and may miss intraperiod moves. Actual alert cooldown unchanged.</small>
 </section>
}
