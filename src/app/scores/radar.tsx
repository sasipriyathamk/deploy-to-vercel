"use client";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {useEffect,useState} from "react";
import {Activity,ArrowUpRight,Bell,BellRing,ChevronDown,History,Search,SlidersHorizontal,Radio} from "lucide-react";
import {TTL,labels,weights,type Entry} from "@/lib/signals/entry";
import {Avatar} from "@/components/ui/avatar";
import {tokenTitle,tokenSubtitle} from "@/lib/logic/metadata";
import type {Signal,EntryView} from "@/lib/signals/store";
const money=(x:number|null)=>x==null?"—":"$"+x.toLocaleString("en-US",{maximumFractionDigits:0});
const clock=(n:number)=>new Date(n).toLocaleTimeString("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const pct=(v:number|null)=>v==null?"—":(v>0?"+":"")+v.toFixed(1)+"%";
const filters=["Ranked","Ready","Watching","Blocked","Alerts"] as const;
const state=(e:Entry,now:number)=>now-e.at>=TTL||e.score==null?"Blocked":e.ready?"Ready":e.reasons.some(s=>/risk|safety|excluded|liquidity|outside|extended/i.test(s))?"Blocked":"Watching";
const href=(e:Entry)=>"/tokens/"+encodeURIComponent(e.mint);
function Line({e,now,first,history=false}:{e:EntryView;now:number;first?:Signal;history?:boolean}){
  const mode=history?"Recorded":state(e,now),expired=!history&&now-e.at>=TTL;
  const score=expired?null:e.score;
  const since=first&&e.mc&&first.entry.mc?100*(e.mc/first.entry.mc-1):null;
  const title=tokenTitle(e.symbol,e.name,e.mint);
  const why=history?"Original signal · check current conditions":expired?"Expired · awaiting a new quote":e.ready?
    (first?"Signal recorded · first MC retained":"Conditions met · awaiting scheduled capture"):e.reasons[0];
  return <details className="er-line" data-state={mode}>
    <summary>
      <div className="er-asset"><Avatar src={e.imageUrl} label={title} size={40}/><div><b>{title}</b><small>{tokenSubtitle(e.symbol,e.name) ?? (e.mint.slice(0,5)+"…"+e.mint.slice(-5))}</small></div></div>
      <div className="er-rank"><div style={{background:"conic-gradient(var(--tone) "+(score??0)+"%, #253341 0)"}}><b>{score??"–"}</b></div><span>{mode}</span></div>
      <div><small>{history?"Surfaced MC":"Quote MC"}</small><b>{money(e.mc)}</b><em>{clock(e.at)} IST</em></div>
      <div><small>{history?"Alert time":"Surfaced MC"}</small><b>{history&&first?clock(first.at):money(first?.entry.mc??null)}</b><em>{history?"IST":first?clock(first.at)+" IST":"Awaiting signal"}</em></div>
      <div><small>Liquidity</small><b>{money(e.liq)}</b><em>Conf {e.conf}</em></div>
      <div><small>5m buys</small><b>{e.share==null?"—":(100*e.share).toFixed(1)+"%"}</b><em>{e.trades} swaps</em></div>
      <div className="er-trigger"><small>{why}</small><ChevronDown size={17}/></div>
    </summary>
    <div className="er-detail">
      <section><strong>Score breakdown</strong>{labels.map((name,i)=><div className="er-factor" key={name}><span>{name}</span><div><i style={{width:(score==null?0:100*e.parts[i]/weights[i])+"%"}}/></div><b>{score==null?"—":e.parts[i]+" / "+weights[i]}</b></div>)}</section>
      <section><strong>Market evidence</strong>
        <p>Pool MC change <b>{pct(e.move)}</b>{e.priorAt?" from "+clock(e.priorAt)+" IST":""}</p>
        <p>5m volume <b>{money(e.volume)}</b> · Pace <b>{e.pace==null?"—":e.pace.toFixed(2)+"×"}</b></p>
        <p>Flow <b>{e.flow??"Missing"}</b> · Tracked buyers <b>{e.wallets}</b></p>
        <p>Lock MC <b>{money(e.lockCap)}</b> · Lock confidence <b>{e.lockConf??"—"}</b></p>
        {!history&&first&&<p>Since signal <b>{pct(since)}</b> · First score {first.entry.score}</p>}
      </section>
      <section><strong>{history?"Recorded signal":e.ready&&!expired?"Conditions met":"What is missing"}</strong>
        {expired&&<p>Quote expired. Waiting for an updated observation.</p>}
        {e.reasons.map(s=><p key={s}>• {s}</p>)}
        {e.ready&&!expired&&<p>Entry checks passed at this observation. Confirm the latest quote before any manual decision.</p>}
        <Link prefetch={false} href={href(e)}>Inspect token <ArrowUpRight size={15}/></Link>
      </section>
    </div>
  </details>;
}

export default function Radar({rows,signals,now}:{rows:EntryView[]|null;signals:Signal[]|null;now:number}){
  const router=useRouter();
  const [kind,setKind]=useState<typeof filters[number]>("Ranked"),[query,setQuery]=useState(""),[order,setOrder]=useState("Score");
  const [limit,show]=useState(15),[tick,setTick]=useState(now),[enabled,enable]=useState(false),[note,setNote]=useState("");
  const time=Math.max(tick,now);
  useEffect(()=>{
    const start=performance.now();
    const update=()=>setTick(now+Math.floor(performance.now()-start));
    const refresh=()=>{update();if(!document.hidden)router.refresh()};
    const timer=setInterval(update,5000),poll=setInterval(refresh,45000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{clearInterval(timer);clearInterval(poll);document.removeEventListener("visibilitychange",refresh)};
  },[now,router]);
  async function toggle(){
    if(enabled){enable(false);setNote("");return}
    try{
      if(!("Notification" in window)||await Notification.requestPermission()!=="granted")throw Error();
      localStorage.setItem("keel.entry.start",String(Date.now()));
      enable(true);setNote("Browser alerts on for new signals while this page is open.");
    }catch{setNote("Browser alerts unavailable. The Alerts tab still records signals.")}
  }
  useEffect(()=>{
    if(!enabled||!signals||!rows)return;
    try{
      const start=Number(localStorage.getItem("keel.entry.start")||Infinity);
      for(const a of signals){
        const e=a.entry,key="keel.entry."+e.mint;
        if(a.at<=start||a.at>time||time-e.at>=TTL||!rows.some(r=>r.mint===e.mint&&r.ready&&r.at>=e.at&&time-r.at<TTL)
          ||Number(localStorage.getItem(key))>=a.at)continue;
        const alert=new Notification("KEEL · "+(e.symbol||e.mint.slice(0,8)),{body:"Entry review · "+e.score+"/100 · Surfaced "+money(e.mc)+" · "+clock(a.at)+" IST",tag:key});
        alert.onclick=()=>{window.focus();router.push(href(e));alert.close()};
        localStorage.setItem(key,String(a.at));
      }
    }catch{window.setTimeout(()=>{enable(false);setNote("Browser delivery failed. Use the Alerts tab.")},0)}
  },[enabled,signals,rows,time,router]);
  const all=rows??[],log=signals??[],ready=all.filter(e=>state(e,time)==="Ready");
  const active=log.find(s=>time-s.entry.at<TTL&&ready.some(r=>r.mint===s.entry.mint&&r.at>=s.entry.at));
  const q=query.trim().toLowerCase(),history=kind==="Alerts";
  const list=(history?log.map(first=>({e:first.entry,first})):all.filter(e=>kind==="Ranked"||state(e,time)===kind).map(e=>({e,first:log.find(s=>s.entry.mint===e.mint)})))
    .filter(({e})=>!q||e.mint.toLowerCase().includes(q)||e.symbol?.toLowerCase().includes(q)||e.name?.toLowerCase().includes(q));
  const value=(e:Entry)=>order==="Latest"?e.at:order==="Liquidity"?e.liq??0:order==="Confidence"?e.conf:e.score??-1;
  const tier=(e:Entry)=>state(e,time)==="Ready"?2:state(e,time)==="Watching"?1:0;
  if(!history)list.sort((a,b)=>tier(b.e)-tier(a.e)||value(b.e)-value(a.e)||b.e.at-a.e.at);
  const unavailable=history?!signals:!rows;
  return <main className="er">
    <header className="er-head"><div><div className="er-kicker"><Radio size={15}/> KEEL &nbsp; / &nbsp; ENTRY DESK</div>
      <h1>Entry signals</h1><p>Snapshot {clock(now)} IST · Updates every 45s while visible</p></div>
      <div className="er-actions"><Link prefetch={false} href="/scores/history"><History size={16}/> Lock history</Link>
      <button onClick={toggle} aria-pressed={enabled}>{enabled?<BellRing size={16}/>:<Bell size={16}/>}{enabled?"Alerts on":"Browser alerts"}</button></div></header>
    {note&&<p role="status">{note}</p>}
    <div className="er-stats">{[["Ready now",rows?ready.length:"—"],["Watching",rows?all.filter(e=>state(e,time)==="Watching").length:"—"],["Blocked / stale",rows?all.filter(e=>state(e,time)==="Blocked").length:"—"],["Alerts · 24h",signals?log.length===100?"100+":log.length:"—"]].map(([key,v])=><div key={key}><small>{key}</small><strong>{v}</strong></div>)}</div>
    <section className="er-banner" role="status"><Activity size={21}/><div><b>{!rows?"Scan unavailable":active?"New signal · "+(active.entry.symbol||active.entry.mint.slice(0,7))+" · "+money(active.entry.mc):ready.length?"Conditions met · "+ready.length+" ready for review":"Waiting for a qualifying setup"}</b>
    <p>{active?"Surfaced "+clock(active.at)+" IST · Score "+active.entry.score+"/100":"Signals need an 80+ entry score and passing market, confidence and safety checks."}</p></div>
    <button onClick={()=>{setKind("Alerts");setQuery("");show(15)}}>View alerts <ArrowUpRight size={15}/></button></section>
    {!signals&&<p role="alert">Alert history unavailable. No alert delivery assumed.</p>}
    <section className="er-tools"><div className="er-tabs">{filters.map(f=><button key={f} aria-pressed={f===kind} onClick={()=>{setKind(f);show(15)}}>{f}</button>)}</div>
      <label><Search size={16}/><input type="search" aria-label="Search tokens" placeholder="Symbol, name or mint" value={query} onChange={e=>{setQuery(e.target.value);show(15)}}/></label>
      {!history&&<label><SlidersHorizontal size={15}/><select aria-label="Sort within status" value={order} onChange={e=>setOrder(e.target.value)}>{["Score","Latest","Confidence","Liquidity"].map(o=><option key={o}>{o}</option>)}</select></label>}
    </section>
    <p className="er-caption">{history?"First scheduled match per token per IST day · Last 24h · Historical observations":"Up to 120 candidates · Confidence ≥70 · Quotes in the past hour · Ready first"} · {list.length} matches</p>
    {!list.length?<div className="er-empty">{unavailable?"Data unavailable. Refresh to retry.":history?"No matching recorded signals in the past 24 hours.":"No matches. Try Ranked or change your search."}</div>:list.slice(0,limit).map(({e,first})=><Line e={e} key={e.mint+":"+kind+":"+e.at} now={time} first={first} history={history}/>)}
    {limit<list.length&&<button className="er-more" onClick={()=>show(limit+15)}>Show 15 more</button>}
    <details className="er-method"><summary>Scoring rules and limits · v1</summary>
      <p>Priority points, not a probability or a buy instruction. Confidence contributes 25, liquidity and depth 20, five-minute buy share 20, volume pace 15, same-pool trend 15 and recent GMGN flow 5. Missing flow earns zero. These weights are experimental.</p>
      <p>Ready requires ≥80 points. Confidence must be ≥85 now and at lock, or ≥80 with two tracked buyers. Verified quote age ≤5m, MC $11K–$600K, liquidity ≥$8,500. Two same-pool observations 30s–15m apart must confirm a positive move ≤30%. Five-minute buy share ≥52% across ≥10 swaps, volume pace ≥0.8× the hourly average. Safety checks and vetoes apply.</p>
      <p>Surfaced MC is the quote captured on the first passing scheduled scan that IST day. It can differ from lock MC or a trade fill. The Alerts tab stores these observations even when closed. Optional browser notifications need this page open and permission. No automatic orders.</p>
    </details>
  </main>;
}
