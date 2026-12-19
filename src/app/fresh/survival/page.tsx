import Link from "next/link";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/index";
import { loadFreshSurvival } from "@/lib/ui/fresh-survival";
import { Shell } from "@/components/ui/shell";
import { Stat } from "@/components/ui/bits";
import { istDateTime,usd } from "@/lib/ui/format";
import type { SurvivalState } from "@/lib/ui/fresh-survival-logic";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export const metadata={title:"Keel · Fresh Migration Survival"};
const read=unstable_cache(async()=>loadFreshSurvival(await getDb()),["fresh-survival-v1"],{revalidate:60});
const states:SurvivalState[]=["recovered","expansion","holding","cooling","weak","below $5K","stale observation","insufficient data","on curve","migration unknown","entry conflict","entry unverified"];
const fmt=(v:number|null)=>v==null?"—":v.toFixed(1)+"%";
const multiple=(v:number|null,b:number|null)=>v!=null&&b!=null&&b>0?(v/b).toFixed(2)+"x":"—";
const elapsed=(a:number|null,b:number|null)=>a==null||b==null||a<b?"—":Math.round((a-b)/60000)+"m";
const color=(s:SurvivalState)=>s==="recovered"||s==="expansion"?"#22c55e":s==="holding"?"#38bdf8":s==="below $5K"||s==="entry conflict"?"#ef4444":s==="cooling"||s==="weak"?"#f59e0b":"inherit";
export default async function FreshSurvivalPage({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}) {
 const p=await searchParams; const all=await read();
 const selected=states.find(s=>s===p.state);
 const rows=selected?all.filter(r=>r.state===selected):all;
 const count=(s:SurvivalState)=>all.filter(r=>r.state===s).length;
 const migrated=all.filter(r=>r.entry==="verified curve"&&r.poolAt!=null&&r.poolAt>=r.lockAt);
 return <Shell current="fresh">
  <div className="page-h"><h1>Fresh · Migration Survival</h1><p className="dim">Watch the verified entry, first migrated-pool quote, cooling trough and recovery separately. <Link href="/fresh">Back to Fresh locks</Link></p></div>
  <section className="stats">
    <Stat label="Fresh / curve candidates" value={all.length} sub="Newest 200 · 7 days"/>
    <Stat label="Observed post-lock migrations" value={migrated.length} sub="Provider timestamps, not transaction proof"/>
    <Stat label="Recovered / expanding" value={count("recovered")+count("expansion")} sub="Latest observed state"/>
    <Stat label="Cooling" value={count("cooling")} sub="First 60 minutes"/>
    <Stat label="Below $5K" value={count("below $5K")} sub="Latest recorded migrated-pool quote"/>
    <Stat label="Entry conflicts / unknown" value={count("entry conflict")+count("entry unverified")} sub="Excluded from verified cohort"/>
  </section>
  <div className="toolbar"><div className="seg" aria-label="Survival status"><Link href="/fresh/survival">All ({all.length})</Link>{states.map(s=><Link key={s} href={"/fresh/survival?state="+encodeURIComponent(s)} style={{padding:"6px 8px",color:color(s),fontWeight:s===selected?700:400}}>{s} ({count(s)})</Link>)}</div></div>
  <p className="note">PumpSwap-only migration evidence. Includes Fresh-tagged locks and current curve candidates; original tags are not rewritten. Cooling starts at the first recorded migrated-pool quote, not the pool's inferred creation price. Drawdown is sampled; missing readings are shown as —. The 60-minute state requires at least 3 subsequent quotes spanning 45 minutes. Quotes older than two hours are stale. No new provider calls.</p>
  <div className="card" style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}><thead><tr>{["Token","Entry evidence","State","Lock MC","Pool created (IST)","First quote MC","Quote delay","30m low","60m low","60m from pool quote","60m peak drawdown","Coverage","Reclaim","Post peak","Post multiple","Last MC","Last quote (IST)"].map(h=><th key={h} style={{textAlign:"left",padding:"10px 8px"}}>{h}</th>)}</tr></thead>
  <tbody>{rows.map(r=><tr key={r.mint} style={{borderTop:"1px solid var(--line, #374151)"}}>
   <td style={{padding:"10px 8px"}}><Link href={"/tokens/"+r.mint}><b>{r.symbol}</b></Link><div className="dim">{r.mint.slice(0,6)} · {r.confidence??"—"}</div></td>
   <td style={{padding:8}}>{r.entry}</td><td style={{padding:8,color:color(r.state),fontWeight:600}}>{r.state}</td>
   <td style={{padding:8}}>{usd(r.entryMc)}</td><td style={{padding:8}}>{r.poolAt==null?"—":istDateTime(r.poolAt)}</td><td style={{padding:8}}>{usd(r.base)}</td><td style={{padding:8}}>{elapsed(r.baseAt,r.poolAt)}</td>
   <td style={{padding:8}}>{usd(r.low30)}</td><td style={{padding:8}}>{usd(r.low60)}</td><td style={{padding:8,color:r.dd60!=null&&r.dd60>=30?"#ef4444":"inherit"}}>{fmt(r.dd60)}</td>
   <td style={{padding:8}}>{fmt(r.peakDD60)}</td><td style={{padding:8}}>{r.n60} quotes · {elapsed(r.coverageAt,r.baseAt)}</td><td style={{padding:8}}>{elapsed(r.reclaimAt,r.baseAt)}</td>
   <td style={{padding:8}}>{usd(r.postPeak)}</td><td style={{padding:8}}>{multiple(r.postPeak,r.base)}</td><td style={{padding:8}}>{usd(r.latest)}</td><td style={{padding:8}}>{r.latestAt==null?"—":istDateTime(r.latestAt)}</td>
  </tr>)}</tbody></table>{!rows.length&&<p className="note">No rows in this status.</p>}</div>
 </Shell>;
}
