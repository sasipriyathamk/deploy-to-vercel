"use client";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {useEffect,useState} from "react";
import {Activity,ArrowUpRight,Bell,BellRing,ChevronDown,History,Search,SlidersHorizontal} from "lucide-react";
import {TTL,labels,weights,type Entry} from "@/lib/signals/entry";
import {Avatar} from "@/components/ui/avatar";
import {tokenTitle,tokenSubtitle} from "@/lib/logic/metadata";
import {entryState as state,notifyRecorded} from "@/lib/signals/entry-state";
import {ModelNavigation,ModelEntryStrip} from "@/components/ui/model-navigation";
import type {ModelContext} from "@/lib/ui/model-context";
import type {Signal,EntryView} from "@/lib/signals/store";
const money=(x:number|null)=>x==null?"—":"$"+x.toLocaleString("en-US",{maximumFractionDigits:0});
const clock=(n:number)=>new Date(n).toLocaleTimeString("en-GB",{timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const pct=(v:number|null)=>v==null?"—":(v>0?"+":"")+v.toFixed(1)+"%";
const primaryFilters=["Ranked","Runners","Ready","Alerts"] as const;
const secondaryFilters=["Survivors","Locked","Watching","Data pending","Cooldown","Blocked"] as const;
type Filter=typeof primaryFilters[number]|typeof secondaryFilters[number];
const href=(e:Entry)=>"/tokens/"+encodeURIComponent(e.mint);
function Line({e,now,first,context,history=false}:{e:EntryView;now:number;first?:Signal;context?:ModelContext;history?:boolean}){
  const mode=history?"Recorded":state(e,now),expired=!history&&now-e.at>=TTL;
  const score=expired?null:e.score;
  const observed=history?first?.followup?.mc:e.mc;
  const since=first&&observed&&first.entry.mc?100*(observed/first.entry.mc-1):null;
  const title=tokenTitle(e.symbol,e.name,e.mint);
  const why=history?"Original signal · check current conditions":expired?"Expired · awaiting a new quote":e.ready?
    (first?"Signal recorded · previous MC retained":"Conditions met · awaiting scheduled capture"):e.reasons[0];
  return <article className="er-model-wrap"><details className="er-line" data-state={mode}>
    <summary>
      <div className="er-asset"><Avatar src={e.imageUrl} label={title} size={40}/><div><b>{title}</b><small>{tokenSubtitle(e.symbol,e.name) ?? (e.mint.slice(0,5)+"…"+e.mint.slice(-5))}</small></div></div>
      <div className="er-rank"><div style={{background:"conic-gradient(var(--tone) "+(score??0)+"%, #253341 0)"}}><b>{score??"–"}</b></div><span>{mode}</span><small>{e.runnerMultiple!=null?e.runnerMultiple.toFixed(2)+"× lock · runner":e.wave??"Original signal"}</small></div>
      <div><small>{history?"Surfaced MC":"Quote MC"}</small><b>{money(e.mc)}</b><em>{clock(e.at)} IST</em></div>
      <div><small>{history?"Alert time":"Surfaced MC"}</small><b>{history&&first?clock(first.at):money(first?.entry.mc??null)}</b><em>{history?"IST":first?clock(first.at)+" IST":"Awaiting signal"}</em></div>
      <div><small>Liquidity</small><b>{money(e.liq)}</b><em>Conf {e.conf}</em></div>
      <div><small>5m buys</small><b>{e.share==null?"—":(100*e.share).toFixed(1)+"%"}</b><em>{e.trades} swaps</em></div>
      <div className="er-trigger"><small>{why}</small><ChevronDown size={17}/></div>
    </summary>
    <div className="er-detail">
      <section><strong>Score breakdown</strong>{labels.map((name,i)=><div className="er-factor" key={name}><span>{name}</span><div><i style={{width:(score==null?0:100*e.parts[i]/weights[i])+"%"}}/></div><b>{score==null?"—":e.parts[i]+" / "+weights[i]}</b></div>)}</section>
      <section><strong>Market evidence</strong>
        <p>Base score <b>{e.baseScore??e.score??"—"}</b> · Survival bonus <b>+{e.survivalBonus??0}</b></p>
        {!history&&e.previousAt!=null&&<p>Survival evidence <b>{e.survivalBuckets}/4</b> · Next eligible {e.cooldownUntil?new Date(e.cooldownUntil).toLocaleString("en-GB",{timeZone:"Asia/Kolkata"}):"—"} IST</p>}
        <p>Pool MC change <b>{pct(e.move)}</b>{e.priorAt?" from "+clock(e.priorAt)+" IST":""}</p>
        <p>5m volume <b>{money(e.volume)}</b> · Pace <b>{e.pace==null?"—":e.pace.toFixed(2)+"×"}</b></p>
        <p>Flow <b>{e.flow??"Missing"}</b> · Tracked buyers <b>{e.wallets}</b></p>
        <p>Observed post-lock peak <b>{money(e.peak??null)}</b> · Drawdown <b>{pct(e.drawdown??null)}</b></p>
        <p>Qualification <b>{e.qualification??"Not met"}</b></p>
        <p>Lock age <b>{e.lockAgeHours==null?"—":e.lockAgeHours.toFixed(1)+"h"}</b> · Survival windows <b>{e.survivalBuckets??0}/4</b></p>
        <p>Lock MC <b>{money(e.lockCap)}</b> · Lock confidence <b>{e.lockConf??"—"}</b></p>
        {first&&<p>Since signal <b>{pct(since)}</b> · Previous score {first.entry.score}</p>}
        {history&&<p>Latest verified observation <b>{money(first?.followup?.mc??null)}</b>{first?.followup?" · "+new Date(first.followup.at).toLocaleString("en-GB",{timeZone:"Asia/Kolkata"})+" IST":""}</p>}
      </section>
      <section><strong>{history?"Recorded signal":e.ready&&!expired?"Conditions met":"What is missing"}</strong>
        {expired&&<p>Quote expired. Waiting for an updated observation.</p>}
        {e.reasons.map(s=><p key={s}>• {s}</p>)}
        {e.ready&&!expired&&<p>Entry checks passed at this observation. Confirm the latest quote before any manual decision.</p>}
        <Link prefetch={false} href={href(e)}>Inspect token <ArrowUpRight size={15}/></Link>
      </section>
    </div>
  </details><ModelEntryStrip context={context} now={now} assessment={history?undefined:{mc:e.mc,ready:mode==="Ready"}}/><ModelNavigation mint={e.mint} active="v1"/></article>;
}

export default function Radar({rows,signals,contexts,now,initialKind="Ranked",initialQuery=""}:{rows:EntryView[]|null;signals:Signal[]|null;contexts:Record<string,ModelContext>;now:number;initialKind?:Filter;initialQuery?:string}){
  const router=useRouter();
  const [kind,setKind]=useState<Filter>(initialKind),[query,setQuery]=useState(initialQuery),[order,setOrder]=useState("Score");
  const [v2Label,setV2Label]=useState(""),[mcBand,setMcBand]=useState(""),[entryFilter,setEntryFilter]=useState(""),[limit,show]=useState(15),[tick,setTick]=useState(now),[enabled,enable]=useState(false),[note,setNote]=useState("");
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
    if(!enabled||!signals)return;
    try{
      const start=Number(localStorage.getItem("keel.entry.start")||Infinity);
      for(const a of signals){
        const e=a.entry,key="keel.entry."+e.mint;
        if(!notifyRecorded(a,time,start,Number(localStorage.getItem(key))))continue;
        const alert=new Notification("KEEL · "+(e.symbol||e.mint.slice(0,8)),{body:"Entry review · "+e.score+"/100 · Surfaced "+money(e.mc)+" · "+clock(a.at)+" IST",tag:key});
        alert.onclick=()=>{window.focus();router.push(href(e));alert.close()};
        localStorage.setItem(key,String(a.at));
      }
    }catch{window.setTimeout(()=>{enable(false);setNote("Browser delivery failed. Use the Alerts tab.")},0)}
  },[enabled,signals,time,router]);
  const all=rows??[],log=signals??[],ready=all.filter(e=>state(e,time)==="Ready");
  const active=log.find(s=>notifyRecorded(s,time,0,0));
  const runners=all.filter(e=>e.runnerMultiple!=null),runnerTotal=all[0]?.runnerTotal??0;
  const q=query.trim().toLowerCase(),history=kind==="Alerts";
  const v2Labels=[...new Set(Object.values(contexts).map(c=>c.v2_label).filter((x):x is string=>!!x))].sort();
  const list=(history?log.map(first=>({e:first.entry,first})):all.filter(e=>kind==="Ranked"||(kind==="Runners"?e.runnerMultiple!=null:kind==="Survivors"?e.sampledSurvival:kind==="Locked"?e.lockCap!=null:state(e,time)===kind)).map(e=>({e,first:log.find(s=>s.entry.mint===e.mint)})))
    .filter(({e})=>(!q||e.mint.toLowerCase().includes(q)||e.symbol?.toLowerCase().includes(q)||e.name?.toLowerCase().includes(q))&&(!v2Label||(v2Label==="No V2"?contexts[e.mint]?.v2_label==null:contexts[e.mint]?.v2_label===v2Label))&&(!entryFilter||(entryFilter==="alert"?contexts[e.mint]?.alert_mc!=null:entryFilter==="watch"?contexts[e.mint]?.watch_mc!=null:contexts[e.mint]?.setup_mc!=null))&&(!mcBand||(e.mc!=null&&(mcBand==="low"?e.mc>=11000&&e.mc<=100000:mcBand==="mid"?e.mc>100000&&e.mc<=1000000:e.mc>1000000&&e.mc<=15000000))));
  const value=(e:Entry)=>order==="Latest"?e.at:order==="Liquidity"?e.liq??0:order==="Confidence"?e.conf:order==="Quote MC"?e.mc??-1:order==="V2 score"?contexts[e.mint]?.v2_score??-1:e.score??-1;
  const tier=(e:EntryView)=>state(e,time)==="Ready"?4:e.runnerMultiple!=null?3:state(e,time)==="Watching"?2:state(e,time)==="Data pending"?1:0;
  if(!history)list.sort((a,b)=>(order==="Score"?tier(b.e)-tier(a.e):0)||value(b.e)-value(a.e)||b.e.at-a.e.at);
  const unavailable=history?!signals:!rows;
  return <main className="er">
    <header className="er-head"><div>
      <h1>Entry signals</h1><p>Snapshot {clock(now)} IST · Updates every 45s while visible</p></div>
      <div className="er-actions"><Link prefetch={false} href="/confidence-v2"><Activity size={16}/> Confidence V2</Link><Link prefetch={false} href="/scores/history"><History size={16}/> Lock history</Link>
      <button onClick={toggle} aria-pressed={enabled}>{enabled?<BellRing size={16}/>:<Bell size={16}/>}{enabled?"Alerts on":"Browser alerts"}</button></div></header>
    {note&&<p role="status">{note}</p>}{initialQuery&&<p><Link href="/scores">Back to all tokens and alerts</Link> · Token-specific alert history</p>}
    <div className="er-stats er-entry-stats">{[["Ready now",rows?ready.length:"—"],["Runners covered",rows?runners.length+" / "+runnerTotal:"—"],["Data pending",rows?all.filter(e=>state(e,time)==="Data pending").length:"—"],["Alerts · 24h",signals?log.filter(s=>time-s.at<86400000).length:"—"]].map(([key,v])=><div key={key}><small>{key}</small><strong>{v}</strong></div>)}</div>
    <div className="er-status-strip" aria-label="Other entry statuses">{(["Watching","Cooldown","Blocked"] as const).map(label=><button key={label} aria-pressed={kind===label} data-mode={label} onClick={()=>{setKind(label);show(15)}}><i/>{label} <b>{rows?all.filter(e=>state(e,time)===label).length:"—"}</b></button>)}</div>
    <section className="er-banner" role="status"><Activity size={21}/><div><b>{!rows?"Scan unavailable":active?"New signal · "+(active.entry.symbol||active.entry.mint.slice(0,7))+" · "+money(active.entry.mc):ready.length?"Conditions met · "+ready.length+" ready for review":"Waiting for a qualifying setup"}</b>
    <p>{active?"Surfaced "+clock(active.at)+" IST · Score "+active.entry.score+"/100":"Signals need an 80+ entry score and passing market, confidence and safety checks."}</p></div>
    <button onClick={()=>{setKind("Alerts");setQuery("");show(15)}}>View alerts <ArrowUpRight size={15}/></button></section>
    {!signals&&<p role="alert">Alert history unavailable. No alert delivery assumed.</p>}
    <section className="er-tools"><div className="er-tabs">{primaryFilters.map(f=><button key={f} aria-pressed={f===kind} onClick={()=>{setKind(f);show(15)}}>{f}</button>)}</div>
      <label><Search size={16}/><input type="search" aria-label="Search tokens" placeholder="Symbol, name or mint" value={query} onChange={e=>{setQuery(e.target.value);show(15)}}/></label>
      {!history&&<label><SlidersHorizontal size={15}/><select aria-label="Filter status or cohort" value={(secondaryFilters as readonly string[]).includes(kind)?kind:""} onChange={e=>{setKind((e.target.value||"Ranked") as Filter);show(15)}}><option value="">More filters</option>{secondaryFilters.map(f=><option key={f}>{f}</option>)}</select></label>}
      {!history&&<label><SlidersHorizontal size={15}/><select aria-label="Sort results" value={order} onChange={e=>setOrder(e.target.value)}>{["Score","Latest","Confidence","Liquidity","Quote MC","V2 score"].map(o=><option key={o}>{o}</option>)}</select></label>}
      <label><SlidersHorizontal size={15}/><select aria-label="V2 model label" value={v2Label} onChange={e=>{setV2Label(e.target.value);show(15)}}><option value="">All V2 labels</option>{v2Labels.map(v=><option key={v}>{v}</option>)}<option>No V2</option></select></label>
      <label><SlidersHorizontal size={15}/><select aria-label="Observed MC range" value={mcBand} onChange={e=>{setMcBand(e.target.value);show(15)}}><option value="">All MC ranges</option><option value="low">$11K–$100K</option><option value="mid">$100K–$1M</option><option value="high">$1M–$15M</option></select></label>
      <label><SlidersHorizontal size={15}/><select aria-label="Entry history" value={entryFilter} onChange={e=>{setEntryFilter(e.target.value);show(15)}}><option value="">Any entry history</option><option value="alert">Actual alert</option><option value="watch">V2 conviction watch</option><option value="setup">Lifecycle watch</option></select></label>
      <button onClick={()=>{setEntryFilter("");setV2Label("");setMcBand("");setQuery("");setKind("Ranked");setOrder("Score");show(15)}}>Clear filters</button>
    </section>
    <p className="er-caption">{history?"Recorded entry signals · Last 7 days (latest 100) · Rolling 24h cooldown":"Runner-first coverage · Up to 300 runners + 60 other locked + 60 unlocked · Readiness remains separate"} · {list.length} matches</p>
    {!list.length?<div className="er-empty">{unavailable?"Data unavailable. Refresh to retry.":history?"No matching recorded signals in the past 7 days.":"No matches. Try Ranked or change your search."}</div>:list.slice(0,limit).map(({e,first})=><Line e={e} key={e.mint+":"+kind+":"+e.at} now={time} first={first} context={contexts[e.mint]} history={history}/>)}
    {limit<list.length&&<button className="er-more" onClick={()=>show(limit+15)}>Show 15 more</button>}
    <details className="er-method"><summary>Scoring rules and limits · v2</summary>
      <p>Priority points, not a probability or a buy instruction. Confidence contributes 25, liquidity and depth 20, five-minute buy share 20, volume pace 15, same-pool trend 15 and recent GMGN flow 5. Missing flow earns zero. These weights are experimental.</p>
      <p>Ready requires ≥80 points. Confidence must be ≥85 now and at lock, or ≥80 with two tracked buyers. A lock aged ≥24h with original confidence ≥80, current confidence ≥85 and four verified survival windows can also qualify. Verified quote age ≤5m, MC $11K–$15M, liquidity ≥$8,500. Two same-pool observations 30s–15m apart must confirm a positive move ≤30%. Five-minute buy share ≥52% across ≥10 swaps, volume pace ≥0.8× the hourly average. Safety checks and vetoes apply.</p>
      <p>Surfaced MC is immutable per alert. A repeat requires at least 24 rolling hours, a fresh qualifying quote, four sampled six-hour windows above the MC and liquidity floors, and a meaningful improvement in base score or a new catalyst. Verified survival adds up to five points, never bypassing a hard gate. Samples do not prove continuous survival. It can differ from lock MC or a trade fill. The Alerts tab stores these observations even when closed. Optional browser notifications need this page open and permission. No automatic orders.</p>
    </details>
  </main>;
}
