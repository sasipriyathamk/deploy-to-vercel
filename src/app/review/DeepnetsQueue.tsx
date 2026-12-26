"use client";
import { CodexLink } from "@/components/ui/codex-link";
import { useEffect,useState } from "react";
import { useRouter } from "next/navigation";
import type { CaptureResult } from "@/lib/ui/deepnets-jobs";
import s from "./deepnets-queue.module.css";
type Candidate={mint:string;symbol:string;confidence:number|null;mc:number|null};
type Job={mint:string;state:string;requestedAt:string;result:CaptureResult|null;failure:string|null};
const pct=(v:number|null)=>v==null?"Unavailable":v+"%";
export default function DeepnetsQueue({candidates,compact=false}:{candidates:Candidate[];compact?:boolean}){
  const router=useRouter();
  const [mint,setMint]=useState(candidates[0]?.mint??"");
  const [pass,setPass]=useState("");
  const [job,setJob]=useState<Job|null>(null);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [age,setAge]=useState(false);
  const [watch,setWatch]=useState(false);
  const candidate=candidates.find(t=>t.mint===mint);
  useEffect(()=>{
    if(!watch||!mint||!pass)return;
    let cancelled=false;
    const controller=new AbortController();
    const read=async()=>{
      if(document.hidden)return;
      try{
        const res=await fetch("/api/deepnets-capture?mint="+encodeURIComponent(mint),{headers:{"x-keel-passcode":pass},cache:"no-store",signal:controller.signal});
        const body=await res.json();
        if(cancelled)return;
        if(!res.ok){setMessage(body.error||"Could not read status");setWatch(false);return}
        setJob(body.job);
        if(body.job&&!["queued","running"].includes(body.job.state))setWatch(false);
      }catch{if(!cancelled){setMessage("Connection interrupted. Use Check status to try again.");setWatch(false)}}
    };
    const interval=setInterval(()=>void read(),10000);
    const timer=setTimeout(()=>{setWatch(false);setMessage("Automatic status checks paused. Use Check status to resume.");},180000);
    return()=>{cancelled=true;clearInterval(interval);clearTimeout(timer);controller.abort()};
  },[watch,mint,pass]);
  async function act(action:"request"|"save"|"status"){
    if(!mint||!pass||busy)return;
    setBusy(true);setMessage("");setWatch(false);
    if(action==="request")setAge(false);
    try{
      const headers={"Content-Type":"application/json","x-keel-passcode":pass};
      const res=action==="status"?await fetch("/api/deepnets-capture?mint="+encodeURIComponent(mint),{headers,cache:"no-store"}):
        await fetch("/api/deepnets-capture",{method:"POST",headers,body:JSON.stringify({action,mint,acceptAge:age})});
      const data=await res.json();
      if(!res.ok){setMessage(data.error||data.reason||"Request failed");return}
      if(action==="save"){setJob(compact?{mint,state:"saved",requestedAt:"",result:null,failure:null}:null);setWatch(false);setAge(false);if(!compact)setMint(candidates.find(t=>t.mint!==mint)?.mint??"");setMessage("Deepnets review saved.");router.refresh();return}
      setJob(data.job);
      setWatch(Boolean(data.job&&["queued","running"].includes(data.job.state)));
      if(!data.job)setMessage("No request yet.");
    }catch{setMessage("Network error. Try again.")}
    finally{setBusy(false)}
  }
  const report=job?.result;
  const stale=report&&(report.analysisAgeHoursApprox===null||report.analysisAgeHoursApprox>6||Date.now()-Date.parse(report.capturedAt)>21600000);
  return <section className={s.panel}>
    {!compact&&<header className={s.header}><div><h2>Deepnets capture</h2><p>Read the existing public report for one unreviewed active lock. No credit refresh.</p></div><strong className={s.count}>{candidates.length} shown</strong></header>}
    {!candidates.length?<p>No fresh unreviewed locks above $5K.</p>:<>
      <div className={s.controls}>
        {!compact&&<label>Token<select value={mint} onChange={e=>{setMint(e.target.value);setJob(null);setWatch(false);setAge(false);setMessage("")}} disabled={busy}>
          {candidates.map(t=><option key={t.mint} value={t.mint}>{t.symbol} · {t.confidence??"—"} conf · {t.mc==null?"unpriced":"$"+Math.round(t.mc).toLocaleString("en-US")}</option>)}
        </select></label>}
        <label>Keel write passcode<input type="password" autoComplete="off" value={pass} onChange={e=>setPass(e.target.value)} disabled={busy}/></label>
        <button type="button" onClick={()=>void act("request")} disabled={!candidate||!pass||busy||!!job&&["running","draft","saved"].includes(job.state)}>{busy?"Working…":"Fetch Deepnets"}</button>
        <button type="button" className={s.secondary} onClick={()=>void act("status")} disabled={!candidate||!pass||busy}>Check status</button>
        {candidate&&<CodexLink mint={candidate.mint}/>}
        {candidate&&<a href={"https://deepnets.ai/token/"+candidate.mint} target="_blank" rel="noreferrer">Open source ↗</a>}
      </div>
      <p className={s.hint}>Keel reads the existing public report on its server when you click Fetch. No local worker, paid refresh or scheduled polling.</p>
      {busy&&!job&&<p className={s.status} role="status">Contacting production…</p>}
      {job&&<p className={s.status} role="status"><b>{job.state==="queued"?"Queued · click Fetch to process":job.state==="running"?"Reading public report":job.state==="draft"?"Draft ready":job.state==="saved"?"Saved":"Capture failed"}</b>{job.failure&&" · "+job.failure}</p>}
      {report&&job?.state==="draft"&&<div className={s.result}>
        <div className={s.header}><h3>Captured report · {report.report.status.toUpperCase()}</h3><a href={report.source} target="_blank" rel="noreferrer">Verify source ↗</a></div>
        <div className={s.metrics}>
          {Object.entries({"Analysis age":report.analysisAgeHoursApprox==null?"Unavailable":report.analysisAgeHoursApprox+"h (approx.)","Holders":report.report.holders??"Unavailable","Top holder":pct(report.report.topHolder),"Top 10":pct(report.report.top10),"Top network":pct(report.report.network),"Flagged supply":pct(report.report.tagged),"LP locked/burned":pct(report.lpLockedOrBurnedPct),"Liquidity assessment":report.report.safeLiquidity===null?"Unavailable":report.report.safeLiquidity?"Marked safe":"Marked unsafe","Social":report.socialAvailable?"Available":"Unavailable"}).map(([k,v])=><div key={k}><span>{k}</span><strong>{v}</strong></div>)}
        </div>
        {!!report.warnings.length&&<ul>{report.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
        {stale&&<label className={s.check}><input type="checkbox" checked={age} onChange={e=>setAge(e.target.checked)}/> I understand this analysis may be stale.</label>}
        <button type="button" disabled={!report.completeRequiredFields||!!stale&&!age||busy||!pass} onClick={()=>void act("save")}>Confirm and save review</button>
        {!report.completeRequiredFields&&<p>Required evidence is unavailable. Use the existing manual review instead.</p>}
      </div>}
    </>}
    {message&&<p role="status">{message}</p>}
  </section>
}
