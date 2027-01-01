import Link from "next/link";
import type {WaveRead,WavePoint} from "@/lib/lifecycle/wave-evidence";
import {ago,istDateTime,usd} from "@/lib/ui/format";

function PricePoint({p}:{p:WavePoint|null}){
 if(!p)return <span className="dim">Not observed</span>;
 return <><b>{usd(p.mc)}</b><br/><small className="dim">{istDateTime(p.at)} IST · {p.source}<br/>Liq {usd(p.liq)} · conf {p.confidence??"—"}</small></>;
}
export function WaveEvidencePanel({read,now,mint,compact=false}:{read:WaveRead;now:number;mint:string;compact?:boolean}){
 const e=read.evidence;
 return <section className="card pad" aria-label="Wave history">
  <div className="sec-h"><h2>Wave history</h2><span className="dim">{e&&read.status==="current"?"Complete stored replay":e?"Last complete replay · stale":"Unavailable"}</span></div>
  {!e?<p role="status" className="dim">{read.reason??"No complete replay available."}</p>:<>
   <div className="sec-h"><div><strong>{e.episodes.length} dips · {e.episodes.filter(x=>x.recovery).length} recoveries</strong><p className="dim">{e.historyRows} stored history rows · {e.excludedRows} excluded · {e.episodes.filter(x=>x.phase==="pre-lock").length} before lock</p></div><b>{e.life.stageLabel}</b></div>
   <p className="dim">Replayed {istDateTime(e.computedAt)} IST. Last observed {e.through?istDateTime(e.through)+" IST ("+ago(e.through,now)+" ago)":"—"}.</p>
   {read.status!=="current"&&<p role="status">{read.reason}</p>}
   {(e.gapCount>0||e.through==null||now-e.through>30*60000)&&<p role="status" className="dim">Observation gaps: {e.gapCount} over 2h; longest {Math.round(e.maxGapMs/60000)} min. Missing intervals may conceal dips or rebounds.</p>}
   {compact?<Link href={"/tokens/"+mint+"?view=timeline#market-history"} prefetch={false}>View every observed dip →</Link>:<>
    {e.episodes.length>0?<div className="tbl-wrap"><table className="tbl">
     <thead><tr>{["Dip / phase","Prior high","Dip trigger","Observed low","Recovery","Drawdown / duration"].map(h=><th key={h}>{h}</th>)}</tr></thead>
     <tbody>{e.episodes.map((x,i)=><tr key={x.dip.at+":"+i}><td><b>#{i+1}</b><br/>{x.phase}</td><td><PricePoint p={x.high}/></td><td><PricePoint p={x.dip}/></td><td><PricePoint p={x.floor}/></td><td><PricePoint p={x.recovery}/><br/><small>{x.reclaimedAt?("Prior high reclaimed "+istDateTime(x.reclaimedAt)+" IST"):"Prior high not observed regained"}</small></td><td><b className="down">−{x.drawdownPct.toFixed(1)}%</b><br/>{x.durationMs==null?"Open":Math.round(x.durationMs/60000)+" min"}<br/><small className="dim">Max gap {Math.round(x.maxGapMs/60000)}m</small></td></tr>)}</tbody>
    </table></div>:<p className="dim">No qualifying dip observed in the stored history.</p>}
    <p className="dim">Historical provider caps may be FDV or differ by venue. Rank confidence is the confidence recorded at that observation, not a fresh safety decision. Counts are observations, not every market tick. This replay does not alter entry scoring or frozen locks.</p>
   </>}
  </>}
 </section>;
}
