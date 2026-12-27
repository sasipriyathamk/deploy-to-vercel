import { useEffect, useState } from "react";
import { Avatar } from "./avatar";

const cap = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact",maximumFractionDigits:1});
const usd = n => n>0 ? cap.format(n) : "—";
const pct = n => Number.isFinite(n) ? (n>=1?"+":"")+((n-1)*100).toFixed(1)+"%" : "—";
const time = t => t ? new Date(t).toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})+" IST" : "—";

export function PositionMetrics({entry,latest,mc,lastMc,peak,stale,primary}) {
  const ratio = latest>0 && entry>0 ? latest/entry : null;
  return <div className="position-metrics">
    <span>Entry MC<b>{usd(mc)}</b></span>
    <span>{primary?"Est. last MC":"Last MC"}<b>{usd(primary ? mc*ratio : lastMc)}</b></span>
    <span>Peak gain<b>{pct(peak>0 && entry>0 ? peak/entry : null)}</b></span>
    <span>{stale?"Stale gain":"Last gain"}<b className={stale || !ratio?"":ratio>=1?"up":"down"}>{pct(ratio)}</b></span>
  </div>;
}

const books = {Primary:null, Runner:"tracked", Sniper:"sniper_source"};
export function Positions({open,children}) {
  const [book,select]=useState("Primary");
  const [rows,setRows]=useState();
  const [error,setError]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      if (document.hidden) return;
      try {
        const res=await fetch("/api/agent/opportunities?view=positions",{signal:controller.signal,cache:"no-store"});
        const data=await res.json();
        if(!res.ok || !Array.isArray(data.study)) throw Error();
        setRows(data.study);
        setError(false);
      } catch { if(!controller.signal.aborted) setError(true); }
    }
    load();
    const timer=setInterval(load,60000);
    document.addEventListener("visibilitychange",load);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener("visibilitychange",load)};
  },[]);
  const list=rows?.filter(x=>x.source===books[book]) ?? [];
  const {entries=0,wins=0,signals=0,missing=0}=list[0]??{};
  return <>
    <div className="groups position-books" role="group" aria-label="Paper positions">
      {Object.entries(books).map(([name,source])=>{
        const totals=rows?.find(x=>x.source===source);
        const count=!source ? open : rows ? totals ? totals.entries-totals.wins : 0 : "—";
        return <button key={name} aria-pressed={name===book} onClick={()=>select(name)}>{name} · {count}</button>;
      })}
    </div>
    {book==="Primary" ? <><p>Primary paper trades · Tab counts show open positions. Estimated MC assumes unchanged supply.</p>{children}</> :
    <>
      {error && <p role="alert">Study data unavailable. {rows && "Showing the last loaded snapshot."}</p>}
      {!rows && !error && <p role="status">Loading paper entries…</p>}
      {rows && <>
        <h2>{book} paper entries <small>7 days · Synthetic</small></h2>
        <p>{entries-wins} open · {wins}/{entries} hit 2× · {signals-entries-missing} pending · {missing} missing fills</p>
        <p>Latest 40 signals · Gross price changes before costs. The first 2× close is fixed while peaks keep updating.</p>
        {!list.length && <p>No {book} signals in the past seven days.</p>}
        {list.map(r=><article className="study-position" key={r.mint+":"+r.id}>
          <div className="study-title"><a href={"/tokens/"+r.mint}><Avatar token={r} compact/>{r.symbol||r.mint.slice(0,6)}</a>
            <b>{r.closed ? "Closed "+(r.exit_price/r.entry).toFixed(2)+"×" : r.entry ? "Open · 2× target" : "Awaiting or missing fill"}</b>
          </div>
          <p>{r.evidence.reasons.join(" + ")} · {time(r.filled||r.signal_at)}</p>
          {r.entry>0 && <>
            <PositionMetrics entry={r.entry} latest={r.latest} mc={r.entry_mc} lastMc={r.latest_mc} peak={r.peak} stale={r.stale}/>
            <p>Entry ${r.entry.toPrecision(5)} · {r.fill_source} · Last mark {time(r.marked)}</p>
            {r.closed && <p>Closed {time(r.closed)} · {r.after_count} later snapshots</p>}
          </>}
        </article>)}
      </>}
    </>}
  </>;
}
