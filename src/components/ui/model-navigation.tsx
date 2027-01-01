import Link from "next/link";
import {Activity,ChartNoAxesCombined,FlaskConical,CandlestickChart,ArrowUpRight} from "lucide-react";
import type {ModelContext} from "@/lib/ui/model-context";
import {freshV2,timelySetup} from "@/lib/ui/model-context-pure";
import "./model-navigation.css";
const exact=(n:number|null|undefined)=>n==null?"—":"$"+Math.round(n).toLocaleString("en-US");
const clock=(v:string|null|undefined)=>v?new Date(v).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})+" IST":"Not recorded";
export function ModelNavigation({mint,active}:{mint:string;active?:"v1"|"v2"|"token"}){const id=encodeURIComponent(mint);return <nav className="mn-nav" aria-label="Token navigation">
 {active!=="token"&&<Link prefetch={false} href={"/tokens/"+id} title="Token details"><Activity size={15}/> Details</Link>}
 <Link prefetch={false} href={"/tokens/"+id+"?view=timeline"} title="Lifecycle timeline"><ChartNoAxesCombined size={15}/> Timeline</Link>
 {active!=="v1"&&<Link prefetch={false} href={"/scores?mint="+id} title="V1 scores"><CandlestickChart size={15}/> V1</Link>}
 {active!=="v2"&&<Link prefetch={false} href={"/confidence-v2?mint="+id} title="V2 score history"><FlaskConical size={15}/> V2</Link>}
 <a href={"https://gmgn.ai/sol/token/"+id} target="_blank" rel="noopener noreferrer" title="Open GMGN"><ArrowUpRight size={15}/> GMGN</a>
 </nav>}
export function ModelEntryStrip({context:c,now,assessment,showV2=true}:{context:ModelContext|null|undefined;now:number;assessment?:{mc:number|null;ready:boolean};showV2?:boolean}){
 if(!c)return <p className="mn-muted">Model history unavailable.</p>;
 const fresh=freshV2(c.v2_quote_at,now);
 return <div className="mn-shell">
 {showV2&&<div className="mn-labels"><span className="mn-chip" data-tone={c.v2_label==="Conviction watch"&&fresh&&c.v2_revision==="2.1"?"good":c.v2_label==="Risk veto"?"risk":"warn"}>{c.v2_revision==="2.0"?"V2.0 pilot":"V2"} {c.v2_score??"—"} · {c.v2_label??"Not recorded"}</span>{c.v2_label&&<span className="mn-chip" data-tone={fresh?"good":"warn"}>{fresh?"Recent V2 quote":"Stale V2 quote"} · {c.v2_evidence??"—"}% evidence</span>}</div>}
 <div className="mn-entries">
 <div><small>V1 lock MC</small><b>{exact(c.lock_mc)}</b><em>{c.lock_mc!=null?"Conf "+(c.lock_conf??"—")+" · "+clock(c.lock_at):"Not locked"}</em></div>
 <div><small>Latest actual alert MC</small><b>{exact(c.alert_mc)}</b><em>{c.alert_mc!=null?"Score "+(c.alert_score??"—")+" · "+clock(c.alert_at):"No alert recorded"}</em></div>
 <div><small>First V2 conviction watch</small><b>{exact(c.watch_mc)}</b><em>{c.watch_mc!=null?"Research "+c.watch_score+" · "+clock(c.watch_at):"No qualifying watch"}</em></div>
 <div><small>Lifecycle watch MC</small><b>{exact(c.setup_mc)}</b><em>{c.setup_mc!=null?c.setup_model+" · "+(timelySetup(c)?"Timely journal":"Late journal")+" · "+clock(c.setup_at):"No journaled watch · see timeline for replay"}</em></div>
 {assessment&&<div><small>{assessment.ready?"V1 ready quote MC":"V1 assessment quote MC"}</small><b>{exact(assessment.mc)}</b><em>{assessment.ready?"Conditions met; not an alert":"Not a suggested entry"}</em></div>}
 </div></div>
}
