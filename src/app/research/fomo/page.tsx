import Link from "next/link";
import {getDb} from "@/lib/db";
import {readFomoCoverage} from "@/lib/research/fomo-schedule";
import {TokenIdentity} from "@/components/ui/token-identity";
import {ArrowLeft,Database,Clock3} from "lucide-react";
import "../../scores/radar.css";
import "./fomo.css";

export const dynamic="force-dynamic";
export const metadata={title:"FOMO thesis coverage · Keel"};
const format=(n:number)=>n.toLocaleString("en-IN");
const stamp=(s:string|null)=>s?new Date(s).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}):"Never";
const laneNames:Record<string,string>={signal:"Recent entry signals",active:"Active / new locks & PRO alerts",archive:"Historical locks & alerts"};
const cadence:Record<string,string>={signal:"6h target · first 48h after signal",active:"24h target",archive:"7d target · best effort"};
export default async function FomoCoverage(){
 const data=await getDb().then(readFomoCoverage).catch(()=>null);
 const sum=(key:"total"|"checked"|"with_theses"|"fresh"|"due"|"never")=>data?.lanes.reduce((s,l)=>s+Number(l[key]),0)??0;
 const total=sum("total"),checked=sum("checked"),fresh=sum("fresh");
 return <main className="er fomo-coverage">
 <header className="er-head"><div><div className="er-kicker"><Database size={15}/> RESEARCH / FOMO</div><h1>Thesis coverage</h1><p>Locked tokens, entry signals and PRO alerts · stored evidence only</p></div><div className="er-actions"><Link href="/scores" prefetch={false}><ArrowLeft size={16}/> Entry signals</Link></div></header>
 {!data?<div className="er-empty" role="alert">Coverage unavailable. No freshness assumed.</div>:<>
 <section className="er-banner" role="status"><Clock3 size={22}/><div><b>{!data.enabled?"Collection disabled":!data.configured?"Waiting for FOMO authentication":"Free FOMO queue enabled"}</b><p>{!data.configured?"No provider calls can run until the free FOMO credential is configured.":"Rate-limited automatic collection; targets are not delivery guarantees."} PumpFOMO remains an independent optional fallback.</p></div></section>
 <div className="er-stats">{[[ "Eligible tokens",format(total)],["Ever checked",format(checked)+" / "+format(total)],["Within refresh target",format(fresh)],["Never checked",format(sum("never"))]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
 <section className="fomo-quota"><div><small>FOMO calls admitted · UTC</small><b>{data.quota?.admitted??"—"} / {data.cap}</b></div><div><small>Auth calls admitted · UTC</small><b>{data.quota?.auth??"—"} / {data.authCap}</b></div><div><small>Collector attempts · rolling 24h</small><b>{data.quota?.attempts??"—"}</b></div><div><small>Retained thesis evidence</small><b>{format(sum("with_theses"))} tokens</b></div></section>
 <h2>Refresh queue</h2>
 <div className="fomo-lanes">{["signal","active","archive"].map(key=>{const l=data.lanes.find(x=>x.lane===key),n=Number(l?.total??0),f=Number(l?.fresh??0);return <article key={key}><small>{cadence[key]}</small><h3>{laneNames[key]}</h3><strong>{format(f)} / {format(n)}<small> within target</small></strong><div className="fomo-meter"><span style={{width:(n?100*f/n:0)+"%"}}/></div><p>{format(Number(l?.due??0))} due · {format(Number(l?.never??0))} never checked · {format(Number(l?.empty??0))} checked empty</p><p>Latest receipt: {stamp(l?.last_success??null)} IST</p></article>})}</div>
 <p className="fomo-note">One newest page per token per collection. Empty responses are checked, not invented theses. Older retained claims are not evidence of current activity. Cadences are targets; free quota, authentication and provider cooldown may delay them.</p>
 <h2>Latest receipts &amp; priority signals</h2>
 <div className="fomo-table">{data.receipts.length?data.receipts.map(r=><article key={r.mint}><Link href={"/tokens/"+encodeURIComponent(r.mint)+"?view=evidence#theses"} prefetch={false}><TokenIdentity row={r} size={36}/></Link><div><small>Queue</small><b>{laneNames[r.lane]??r.lane}</b></div><div><small>Last success</small><b>{stamp(r.last_success_at)}</b></div><div><small>Retained theses</small><b>{r.thesis_count??"—"}</b></div><div><small>Receipt</small><b>{r.status??"Not yet checked"}</b></div></article>):<div className="er-empty">No recent receipts or surfaced entries.</div>}</div>
 </>}
 </main>;
}
