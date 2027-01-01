import Link from "next/link";
import {ArrowUpRight,Clock3,Layers3,ShieldCheck} from "lucide-react";
import {entryState} from "@/lib/signals/entry-state";
import {labels,weights,TTL} from "@/lib/signals/entry";
import type {EntryView,Signal} from "@/lib/signals/store";
import {istDateTime,usd} from "@/lib/ui/format";

const stamp=(n:number|null|undefined)=>n&&n>0?istDateTime(n)+" IST":"Unavailable";
const pct=(n:number|null|undefined)=>n==null?"—":(n>0?"+":"")+n.toFixed(1)+"%";
function Fact({label,value,detail}:{label:string;value:React.ReactNode;detail?:string}){
 return <div className="keel-entry-fact"><small>{label}</small><strong>{value}</strong>{detail&&<span>{detail}</span>}</div>;
}

/** A display-only read of the canonical entry evaluator and immutable alert records. */
export function TokenEntrySummary({entry,signals,now,mint}:{entry:EntryView|null;signals:Signal[]|null;now:number;mint:string}){
 const mode=entry?entryState(entry,now):"Unavailable";
 const score=entry&&entry.at<=now&&now-entry.at<TTL?entry.score:null;
 const last=signals?.[0];
 const path="/tokens/"+encodeURIComponent(mint);
 const reasons=entry?.reasons??[];
 return <section className="keel-entry-card" aria-labelledby="token-entry-title" data-state={mode}>
  <header className="keel-entry-head"><div><h2 id="token-entry-title">Entry assessment</h2><span>Same rules as the Entry Signals desk</span></div><Link prefetch={false} href="/scores">Entry desk <ArrowUpRight size={14}/></Link></header>
  <div className="keel-entry-main">
   <div className="keel-entry-score">
    <div className="keel-score-ring" style={{background:`conic-gradient(var(--entry-tone) ${score??0}%,#273442 0)`}}><div><b>{score??"—"}</b><small>/ 100</small></div></div>
    <div><span className="keel-entry-state">{mode}</span><h3>{entry?.wave??"Evidence unavailable"}</h3><p>{entry?.ready&&score!=null?"Entry checks met at this snapshot; alert capture is separate.":reasons[0]??"No assessment available for this token."}</p><small><Clock3 size={12}/> {stamp(entry?.at)}</small></div>
   </div>
   <div className="keel-entry-facts">
    <Fact label="Frozen lock MC" value={usd(entry?.lockCap)} detail={entry?.lockConf!=null?`Lock confidence ${entry.lockConf}`:undefined}/>
    <Fact label="Latest surfaced MC" value={last?usd(last.entry.mc):signals===null?"—":"No alert"} detail={last?stamp(last.at):signals===null?"History unavailable":"Not recorded"}/>
    <Fact label="Quote liquidity" value={entry?.quoteReceipt?usd(entry.liq):"—"} detail={entry?.quoteReceipt?(score!=null?"Verified at quote time":"Stored · verify freshness"):"Direct receipt unavailable"}/>
    <Fact label="Tracked buyers" value={entry?.wallets??"—"} detail="Recorded token-level count"/>
   </div>
  </div>
  <div className="keel-entry-context">
   <div><span>5m buy share</span><b>{entry?.share!=null?(100*entry.share).toFixed(1)+"%":"—"}</b></div>
   <div><span>Volume pace</span><b>{entry?.pace!=null?entry.pace.toFixed(2)+"×":"—"}</b></div>
   <div><span>Same-pool move</span><b>{pct(entry?.move)}</b></div>
   <div><span>Survival windows</span><b>{entry?entry.survivalBuckets+"/4":"—"}</b></div>
  </div>
  <details className="keel-entry-fold"><summary><ShieldCheck size={17}/> Checks and score breakdown <span>{reasons.length?reasons.length+" conditions":"View evidence"}</span></summary>
   {entry?<div className="keel-entry-expanded">
    <div className="keel-entry-factors">{labels.map((name,i)=><div key={name}><span>{name}</span><div><i style={{width:(score==null?0:100*entry.parts[i]/weights[i])+"%"}}/></div><b>{score==null?"—":entry.parts[i]+"/"+weights[i]}</b></div>)}<p>Survival bonus: +{entry.survivalBonus} · Base: {score==null?"—":entry.baseScore??"—"}</p></div>
    <div>{reasons.length?<ul>{reasons.map(reason=><li key={reason}>{reason}</li>)}</ul>:<p>All evaluation checks met at this snapshot.</p>}<p>Safety receipt: {stamp(entry.safetyAt)}. {entry.cooldownUntil?("Cooldown expires "+stamp(entry.cooldownUntil)+"."):"No rolling cooldown recorded."}</p></div>
   </div>:<p>Entry evidence could not be loaded. No score or readiness assumed.</p>}
  </details>
  <details className="keel-entry-fold"><summary><Layers3 size={17}/> Recorded entry alerts <span>{signals===null?"Unavailable":signals.length+" latest"}</span></summary>
   {signals===null?<p>Alert history unavailable.</p>:signals.length?<div className="keel-entry-alerts">{signals.map(s=><div key={s.at}><span>{stamp(s.at)}</span><b>{usd(s.entry.mc)}</b><span>Score {s.entry.score??"—"}/100</span><span>Follow-up {s.followup?usd(s.followup.mc):"unavailable"}</span></div>)}</div>:<p>No recorded entry alert for this token.</p>}
  </details>
  <footer><Link prefetch={false} href={path+"?view=evidence#theses"}>FOMO theses <ArrowUpRight size={14}/></Link><Link prefetch={false} href={path+"?view=evidence#tracked-wallet-buys"}>Tracked buys <ArrowUpRight size={14}/></Link><Link prefetch={false} href={path+"?view=timeline#market-history"}>Lock timeline <ArrowUpRight size={14}/></Link></footer>
 </section>;
}
