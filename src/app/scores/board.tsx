"use client";
import {ArrowUpRight} from "lucide-react";
import Link from "next/link";
import {Avatar} from "@/components/ui/avatar";
import {tokenTitle,tokenSubtitle} from "@/lib/logic/metadata";
import {useState} from "react";

type Row={mint:string;symbol:string|null;name:string|null;imageUrl:string|null;at:number|null;cap:number|null;conf:number|null;liq:number|null;
  issue:string|null;factors:(number|null)[];count:number;catalyst:number|null;opportunity:number|null;
  volume:number|null;change:number|null;source:string|null;quoteAt:number|null;gmgnAt:number|null};
const stamp=(t:number|null)=>t==null?"—":new Date(t).toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const usd=(x:number|null)=>x==null?"—":"$"+x.toLocaleString("en-US",{maximumFractionDigits:0});
const names=["Safety","Momentum","Flow"];
const sorts=["Latest lock","Opportunity","Catalysts","Confidence","Liquidity"];
function Card({row:r,now}:{row:Row;now:number}){
  const token=tokenTitle(r.symbol,r.name,r.mint);
  return <article className="sc-card">
    <header><div style={{display:"flex",alignItems:"center",gap:10,minWidth:0}}><Avatar src={r.imageUrl} label={token} size={36}/><div style={{minWidth:0}}><Link prefetch={false} href={"/tokens/"+encodeURIComponent(r.mint)}>{token} <ArrowUpRight size={15} aria-hidden style={{display:"inline"}}/></Link>
      <small>{r.mint.slice(0,5)}…{r.mint.slice(-5)} · {stamp(r.at)} IST</small>{tokenSubtitle(r.symbol,r.name)&&<small>{r.name}</small>}</div></div>
      <span className="sc-tag">Conf {r.conf??"—"}</span></header>
    <small>{r.at!=null && r.at<=now ? (now-r.at>=7200000?"2h window ended":"Within 2h of lock") : "Timing unknown"}</small>
    <div className="sc-pair">
      <div>2h opportunity<strong>{r.opportunity?.toFixed(1)??"—"}</strong></div>
      <div>Catalyst score<strong>{r.catalyst??"—"} <small>{r.count}/3</small></strong></div>
    </div>
    <div className="sc-bars">{names.map((name,i)=><div key={name}><span>{name}</span>
      <div><i style={{width:(r.factors[i]??0)+"%"}}/></div><b>{r.factors[i]??"—"}</b></div>)}</div>
    <p>Entry MC <b>{usd(r.cap)}</b> · Liquidity <b>{usd(r.liq)}</b></p>
    <details><summary className={r.issue?"sc-warn":""}>{r.issue|| (r.catalyst==null?"Partial catalysts":"View evidence")}</summary>
      <p>Entry source · {r.source??"Unverified"}<br/>Quote · {stamp(r.quoteAt)} IST<br/>GMGN · {stamp(r.gmgnAt)} IST</p>
      <p>1h volume · {usd(r.volume)}<br/>1h price change · {r.change==null?"—":r.change.toFixed(1)+"%"}</p>
      <p>{r.issue?"Aggregate scores withheld.": "Higher confidence raises the estimate. Larger entry caps lower it."} {r.count<3?"Missing or out-of-window factors stay blank.":""}</p>
      <small>{r.mint}</small>
    </details>
  </article>;
}
export default function Board({rows,now}:{rows:Row[]|null;now:number}){
  const [search,setSearch]=useState(""),[sort,setSort]=useState(0),[filter,setFilter]=useState("All"),[limit,setLimit]=useState(12);
  const all=rows??[],q=search.trim().toLowerCase();
  const ranked=all.filter(r=>r.opportunity!=null),full=all.filter(r=>r.catalyst!=null);
  const value=(r:Row)=>[r.at,r.opportunity,r.catalyst,r.conf,r.liq][sort]??-1;
  const filtered=all.filter(r=>(!q||[r.symbol,r.name,r.mint].some(s=>s?.toLowerCase().includes(q)))&&
    (filter==="All"|| (filter==="Scored"?r.opportunity!=null:filter==="Complete"?r.catalyst!=null:filter==="85+"?(r.conf??0)>=85:!!r.issue)))
    .sort((a,b)=>value(b)-value(a));
  return <main className="sc-board">
    <section className="sc-hero">
      <div><span>KEEL &nbsp; / &nbsp; RESEARCH &nbsp; · &nbsp; V1</span><h1>Lock scores</h1>
      <p>Frozen at lock. The two-hour window starts when the token locks. Research only.</p>
      <small>Up to 100 recent locks · Read {stamp(now)} IST</small></div>
      {rows&&<div className="sc-summary">{[["Locks",all.length],["Scored",ranked.length],["Complete",full.length],["Withheld",all.length-ranked.length]].map(([k,n])=><div key={k}><strong>{n}</strong>{k}</div>)}</div>}
    </section>
    <details className="sc-info"><summary>How to read the scores · Method and backtest</summary>
      <p><b>Opportunity / 100</b> estimates how often KEEL recorded a 2× within two hours of lock. A score of 20 means a fitted rate of 20 in 100 similar locks. It does not measure profit or downside. The model uses frozen confidence (81–93) and entry cap ($11K–$600K).</p>
      <p><b>Catalysts / 100</b> averages three GMGN sub-scores equally. Safety reflects concentration and contract controls, momentum includes price, volume and buying pressure, and flow includes buyer mix and social signals. Inputs can overlap or be incomplete. All three scores must be dated within 15 minutes before lock. This experimental index has no validated predictive weight.</p>
      <p><b>Evidence</b> requires a matching market-cap and liquidity receipt within five minutes, liquidity ≥ $8,500, verified holder status, a first lock and no recorded audit flag. A missing flag cannot guarantee accuracy. Quote times may reflect provider receipt. Older locks can lack this evidence.</p>
      <p><b>December 2026</b> · Trained on 769 earlier locks. On 485 later locks, the model’s top 127 captured 28 recorded doubles versus 30 for confidence ≥85. The archive lacked full liquidity checks. Live rules remain unchanged.</p>
    </details>
    {rows&&all.length>0&&<section className="sc-tools" aria-label="Filter lock scores">
      <input type="search" placeholder="Search symbol or mint" aria-label="Search symbol or mint" value={search} onChange={e=>{setSearch(e.target.value);setLimit(12)}}/>
      <select aria-label="Filter" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(12)}}>{["All","Scored","Complete","85+","Withheld"].map(f=><option key={f}>{f}</option>)}</select>
      <select aria-label="Sort descending" value={sort} onChange={e=>{setSort(+e.target.value);setLimit(12)}}>{sorts.map((s,i)=><option key={s} value={i}>{s} ↓</option>)}</select>
      <small role="status">{filtered.length} matches</small>
    </section>}
    {!filtered.length?<p className="sc-info">{!rows?"Stored locks unavailable. Refresh to retry.":!all.length?"No stored locks yet.":"No matches. Try All or clear the search."}</p>:
    <div className="sc-grid">{filtered.slice(0,limit).map(r=><Card key={r.mint} row={r} now={now}/>)}</div>}
    {filtered.length>limit&&<button type="button" onClick={()=>setLimit(limit+12)}>Show more · {filtered.length-limit} remaining</button>}
  </main>;
}
