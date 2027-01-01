"use client";
import {TokenIdentity} from "@/components/ui/token-identity";
import {useState} from "react";
import { Shell } from "@/components/ui/shell";
type Report={error?:string;cost?:string;left?:string;data?:unknown;fallbackReason?:string;actualKind?:string;providerStatus?:number};
type Log={ok:boolean;lockAt?:number;stale?:boolean;fetchedAt?:number;reason?:string;items?:{text:string;at:number}[]};
const date=(t:number)=>new Date(t).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"});
function records(x:unknown):unknown[]{
 if(Array.isArray(x))return x;
 if(!x||typeof x!=="object")return [];
 for(const v of Object.values(x)){const rows=records(v);if(rows.length)return rows}
 return [];
}
export default function Research(){
 const [busy,setBusy]=useState(false);
 const [feed,setFeed]=useState<{mint:string;symbol:string|null;name?:string|null;image_url?:string|null;status:string;last_success_at:string|null;thesis_count:number|null}[]|null>(null);
 const [result,set]=useState<{mint:string;kind:string;p:Report;k:Log}|null>(null);
 return <Shell current="pumpfomo"><div className="pf">
 <style>{`
 .pf{width:100%;color:var(--text);overflow-wrap:anywhere}
 .pf h1{font-size:30px;font-weight:750}.pf h2{font-size:19px;font-weight:650}
 .pf small,.pf a{color:var(--accent)}.pf p{margin:10px 0;color:var(--dim)}
 .pf form,.pf section{display:grid;gap:14px;margin:18px 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
 .pf article,.pf input,.pf select,.pf button{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;min-width:0}
 .pf input,.pf select,.pf button{width:100%;min-height:48px;font-size:16px}
 .pf button{background:var(--accent);color:var(--bg);font-weight:700;cursor:pointer}
 .pf details,.pf aside{padding:12px 0;border-top:1px solid var(--line)}.pf summary{cursor:pointer;padding:10px 0}
 .pf pre{white-space:pre-wrap;word-break:break-word;font-size:13px}
 `}</style>
 <a href="/desk">← Trader Desk</a><h1>PumpFomo research</h1>
 <p>Manual comparison · IST · No token added or score changed</p>
 <button type="button" disabled={busy} onClick={async()=>{setBusy(true);try{const response=await fetch("/api/fomo-feed?limit=20",{cache:"no-store"});const body=await response.json();setFeed(response.ok&&Array.isArray(body.items)?body.items:[])}catch{setFeed([])}finally{setBusy(false)}}}>Load recent recorded FOMO feed</button>
 {feed&&<section><article><h2>Recent retained FOMO receipts</h2>{feed.length===0?<p>No retained rows available; not evidence of zero activity.</p>:feed.map(row=><aside key={row.mint}><a href={"/tokens/"+encodeURIComponent(row.mint)}><TokenIdentity row={row}/></a><p>{row.status} · {row.thesis_count??"Unknown"} theses · {row.last_success_at?new Date(row.last_success_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"}):"No successful receipt"}</p></aside>)}</article></section>}
 <form onSubmit={async e=>{
 e.preventDefault();if(busy)return;
 const f=new FormData(e.currentTarget);const mint=String(f.get("mint")).trim(),kind=String(f.get("kind"));
 setBusy(true);set(null);
 try{
 const paid=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-paid")==="1";
 const p:Report=paid?await fetch("/api/pumpfomo",{method:"POST",headers:{"Content-Type":"application/json","x-keel-passcode":String(f.get("code"))},body:JSON.stringify({mint,kind})}).then(r=>r.json()):{fallbackReason:"No paid call made. Retained FOMO only."};
 const k:Log=await fetch("/api/token-fomo/"+encodeURIComponent(mint)).then(r=>r.json()).catch(()=>({ok:false}));
 set({mint,kind,p,k});
 }catch{set({mint,kind,p:{error:"Request failed. Check credits before retrying."},k:{ok:false}})}finally{setBusy(false)}
 }}>
 <label>Solana mint<input name="mint" required maxLength={44} placeholder="Paste full address"/></label>
 <label>Report<select name="kind"><option value="theses">Latest theses</option><option value="callouts">Pump callouts</option><option value="candles">Hourly prices · 96 hours</option></select></label>
 <label>Keel passcode (paid fallback only)<input type="password" name="code" autoComplete="off"/></label>
 <button disabled={busy}>{busy?"Reading…":"Read stored FOMO · no provider call"}</button><button data-paid="1" disabled={busy}>Explicit paid fallback · est. 4 credits</button></form>
 {result&&<><small>{result.mint} · {result.kind}</small>
 {result.p.fallbackReason?<p role="status">{result.p.fallbackReason}</p>:null}
 <p>Cost {result.p.cost??"unknown"} · Remaining {result.p.left??"unknown"}</p>
 {result.p.error?<p role="alert">{result.p.error}</p>:null}<section>
 <article><h2>PumpFomo · {result.p.actualKind??result.kind}</h2><p>Latest response · verify times before drawing conclusions</p>
 {records(result.p.data).map((row,i)=>{
 const a=row as Record<string,unknown>|null;
 return <details key={i}><summary>{String(a?.thesis??a?.text??a?.content??a?.message??(a?.t?date(Number(a.t))+" · Close "+a.c:"Record "+(i+1))).slice(0,160)}</summary><pre>{JSON.stringify(row,null,2)}</pre></details>
 })}
 <details><summary>Full response</summary><pre>{JSON.stringify(result.p.data,null,2)}</pre></details></article>
 <article><h2>Keel · FOMO</h2><p>{result.k.ok?(result.k.stale?"Stale retained receipt":"Retained receipt")+(result.k.fetchedAt?" · "+date(result.k.fetchedAt):""):"Unavailable · "+(result.k.reason??"unknown")}</p><p>{result.k.lockAt?"Locked "+date(result.k.lockAt):"No verified lock time"}</p>
 {!result.k.items?.length&&<p>No Keel posts available for this mint.</p>}
 {result.k.items?.map((item,i)=><aside key={i}><small>{date(item.at)} {result.k.lockAt?(item.at<=result.k.lockAt?"· Posted by lock":"· After lock"):""}</small><p>{item.text}</p></aside>)}</article>
 </section></>}
 </div></Shell>
}
