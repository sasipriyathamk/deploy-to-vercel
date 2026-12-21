"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PumpThesisView } from "@/lib/research/pump-theses";
import s from "./token-research-workspace.module.css";
import { istDateTime } from "@/lib/ui/format";
const stamp=(n:number|null)=>n==null?"Not recorded":istDateTime(n)+" IST";
const statuses:Record<string,string>={not_requested:"Not fetched",pending:"Processing request",interrupted:"Interrupted — eligible next IST day",ok:"Saved",empty:"No thesis returned",no_coverage:"No provider coverage",credits_unavailable:"Insufficient credits",unrecognized_response:"Unrecognized provider response",provider_error:"Provider unavailable",provider_auth:"Provider authentication unavailable",rate_limited:"Provider rate limit",unavailable:"Storage unavailable"};
export function PumpThesisCard({mint,initial,configured}:{mint:string;initial:PumpThesisView;configured:boolean}){
  const router=useRouter(),[busy,setBusy]=useState(false),[view,setView]=useState(initial),[message,setMessage]=useState("");
  async function fetchTheses(){
    setBusy(true);setMessage("");
    try{
      const response=await fetch("/api/token-pump-theses/"+encodeURIComponent(mint),{method:"POST"});
      const result=await response.json();
      if(result.view)setView(result.view);
      setMessage(result.error??(result.limited?"Today's token or shared 300-attempt limit reached. Saved evidence remains available.":result.view?.status==="ok"?"Theses saved. Available for the next eligible qualitative AI review.":(result.view?.status?`${statuses[result.view.status]??result.view.status}. Existing evidence is unchanged.`:"No new evidence saved. Existing data is unchanged.")));
      router.refresh();
    }catch{setMessage("Request unavailable. Check the saved status before retrying.");}finally{setBusy(false);}
  }
  return <section id="pump-theses" className={s.section}>
    <header className={s.sectionHead}><div><span className={s.eyebrow}>SUPPLEMENTAL CLAIMS</span><h2>PumpFOMO theses</h2></div><span className={s.status}>{statuses[view.status]??view.status}</span></header>
    <p className={s.description}>Optional provider claims, not verified facts. Automatically queued after a confidence lock; manual fetch available for any tracked token · one attempt per mint per day and 300 shared attempts daily (IST). Estimated 4 provider credits per fetch.</p>
    <button type="button" disabled={busy||!configured} onClick={fetchTheses} style={{minHeight:44,padding:"10px 16px",borderRadius:10,border:"1px solid var(--line)",background:"var(--accent)",color:"var(--bg)",fontWeight:700,cursor:busy?"wait":"pointer"}}>{busy?"Fetching…":"Fetch PumpFOMO theses"}</button>
    {!configured&&<p className={s.empty}>Provider is not configured on this deployment.</p>}
    {message&&<p role="status" className={s.description}>{message}</p>}
    <p className={s.description}>Last attempt: {stamp(view.attemptedAt)} · Saved receipt: {stamp(view.savedAt)} · Cost: {view.cost??"Not reported"}</p>
    {view.items.length? <><div className={s.claims}>{view.items.slice(0,6).map((item,i)=><article className={s.claim} key={item.id+":"+i}><b>{item.author}</b><p style={{overflowWrap:"anywhere"}}>{item.text}</p><small>Published {stamp(item.publishedAt)} · Received {stamp(view.savedAt)} · unverified</small></article>)}</div>{view.items.length>6&&<details className={s.details}><summary>Show remaining {view.items.length-6} claims</summary><div className={s.claims}>{view.items.slice(6).map((item,i)=><article className={s.claim} key={item.id+":"+i}><b>{item.author}</b><p style={{overflowWrap:"anywhere"}}>{item.text}</p><small>Published {stamp(item.publishedAt)} · Received {stamp(view.savedAt)}</small></article>)}</div></details>}</>:<p className={s.empty}>No saved PumpFOMO claims. Existing FOMO and social research continues normally.</p>}
  </section>;
}

