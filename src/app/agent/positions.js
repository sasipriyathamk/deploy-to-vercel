import { useEffect, useRef, useState } from "react";
import { Avatar } from "./avatar";
import { comparison, signalTrail, SMOKE_MINT, runnerCounts, runnerStatus, alignedLastMc } from "../../lib/research/runner-view.mjs";

const cap = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact",maximumFractionDigits:1});
const usd = n => n>0 ? cap.format(n) : "—";
const pct = n => Number.isFinite(n) ? (n>=1?"+":"")+((n-1)*100).toFixed(1)+"%" : "—";
const time = t => t ? new Date(t).toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})+" IST" : "—";
const price = n => n>0 ? "$"+Number(n).toPrecision(5) : "—";

export function PositionMetrics({entry,latest,mc,lastMc,peak,stale,primary}) {
  const ratio = latest>0 && entry>0 ? latest/entry : null;
  // Both books show Last MC on the entry supply basis, so Last MC / Entry MC matches Last gain.
  const last = alignedLastMc(mc, entry, latest, primary ? null : lastMc);
  return <div className="position-metrics">
    <span>Entry MC<b>{usd(mc)}</b></span>
    <span>{primary?"Est. last MC":"Last MC"}<b>{usd(last)}</b></span>
    <span>Peak gain<b>{pct(peak>0 && entry>0 ? peak/entry : null)}</b></span>
    <span>{stale?"Stale gain":"Last gain"}<b className={stale || !ratio?"":ratio>=1?"up":"down"}>{pct(ratio)}</b></span>
  </div>;
}

const books = {Primary:null, Runner:"tracked", Sniper:"sniper_source"};
const labels = {open:"Open · 2× target", closed:"Closed", pending:"Pending fill", missing:"Missing fill"};

export function Positions({primary,open,children,book,select,journal=false}) {
  const [waiting,setWaiting]=useState();
  const [rows,setRows]=useState();
  const [error,setError]=useState(false);
  const [loadedAt,setLoadedAt]=useState(0);
  const [now,setNow]=useState(()=>Date.now());
  const busy=useRef(false);
  const reload=useRef(()=>{});
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      if (document.hidden || busy.current) return;
      busy.current=true;
      try {
        const res=await fetch("/api/agent/opportunities?view=positions"+(journal?"&waits=1":""),{signal:controller.signal,cache:"no-store"});
        const data=await res.json();
        if(!res.ok || !Array.isArray(data.study)) throw Error();
        setRows(data.study);
        setWaiting(data.waiting);
        setLoadedAt(Date.now());
        setNow(Date.now());
        setError(false);
      } catch { if(!controller.signal.aborted) setError(true); }
      finally { busy.current=false; }
    }
    reload.current=load;
    load();
    const timer=setInterval(load,30000);
    document.addEventListener("visibilitychange",load);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener("visibilitychange",load)};
  },[journal]);
  const list=(rows?.filter(x=>x.source===books[book] && x.mint!==SMOKE_MINT) ?? [])
    .slice().sort((a,b)=>Date.parse(b.signal_at)-Date.parse(a.signal_at));
  const c=runnerCounts(list, now);
  return <>
    {!journal && primary && <Comparison primary={primary} rows={rows} now={now}/>}
    {book==="Primary" && error && <p role="alert">Study unavailable. Any study counts shown are from the last refresh.</p>}
    <div className="groups position-books" role="group" aria-label="Paper positions">
      {Object.entries(books).map(([name,source])=>{
        const bookRows=rows?.filter(x=>x.source===source && x.mint!==SMOKE_MINT) ?? [];
        const count=!source ? open : rows ? runnerCounts(bookRows, now).open : "—";
        return <button key={name} aria-pressed={name===book} onClick={()=>select(name)}>{name} · {count} open</button>;
      })}
    </div>
    {book==="Primary" ? <><p className="position-note">Primary · $25 paper trades. Diamond signals appear under Runner and Sniper.</p>{children}</> :
    <>
      {error && <p role="alert">Study data unavailable. {rows && "Showing the last loaded snapshot."}</p>}
      {!rows && !error && <p role="status">Loading paper entries…</p>}
      {rows && <>
        <h2>{book} {journal?"signal journal":"paper positions"} <small>7 days · Synthetic{loadedAt ? " · fetched "+time(loadedAt) : ""}</small>
          <button type="button" className="text-action" onClick={()=>reload.current()}>Refresh</button></h2>
        <p>{c.capped ? "Showing "+c.listed+" of "+c.signals+" signals" : c.listed+" signals"} · {c.open} open · {c.closed} closed (hit 2×) · {c.pending} pending · {c.missing} missing fills
          {c.filled ? " · "+c.closed+"/"+c.filled+" filled hit 2×" : ""}</p>
        {journal && <details className="study-position">
          <summary>Latest waits · past hour · up to 25</summary>
          <p>Current checks only. Each new scan replaces the previous wait.</p>
          {!Array.isArray(waiting) ? <p>Wait data unavailable</p> :
            waiting.filter(w=>w.source===books[book]).length===0 ? <p>No recent waits</p> :
            waiting.filter(w=>w.source===books[book]).map(w=><p key={w.mint+":"+w.id}>
              <a href={"/tokens/"+w.mint}>{w.symbol||w.mint.slice(0,6)}</a> · {w.provider||"Source unavailable"} · {w.reason} · {time(w.checked_at)}
            </p>)}
        </details>}
        {!list.length && <p>No {book} signals in the past seven days.</p>}
        {list.map(r=>{
          const status=runnerStatus(r, now);
          return <article className="study-position" key={r.mint+":"+r.id}>
          <div className="study-title"><a href={"/tokens/"+r.mint}><Avatar token={r} compact/>{r.symbol||r.mint.slice(0,6)}</a>
            <b>{status==="closed" && r.entry>0 ? "Closed "+(r.exit_price/r.entry).toFixed(2)+"×" : labels[status]}</b>
          </div>
          <p>{(r.evidence?.reasons||[]).join(" + ")} · {r.evidence?.source ?? "—"} · Signal {time(r.signal_at)}</p>
          {journal && <>
            <p>{r.evidence?.historical?"Prior lock":"Lock"} · {time(Number(r.id)/1000)} · Signal MC {usd(r.evidence?.mc)} · Liquidity {usd(r.evidence?.liq)}</p>
            {signalTrail(r,now).map(event=><p key={event.label}><b>{event.label}</b> · {time(event.at)} {event.source && "· "+event.source}</p>)}
          </>}
          {r.evidence?.forecast?.status!=="ok" && <p>6h outlook unavailable · {r.evidence?.forecast?.status==="outside_window" ? "Outside model window or stale score" : r.evidence?.forecast?.status==="incomplete" ? "Incomplete score inputs" : "No eligible forecast recorded"}</p>}
          {r.evidence?.forecast?.status==="ok" && <p>Experimental 6h outlook at {time(r.evidence.forecast.at)} · 2× before −50% {Math.round(100*r.evidence.forecast.first)}% · −70% risk {Math.round(100*r.evidence.forecast.crash)}%{r.evidence.forecast.missing.length>0?" · Partial data":""}</p>}
          {r.entry>0 && <>
            <PositionMetrics entry={r.entry} latest={r.latest} mc={r.entry_mc} lastMc={r.latest_mc} peak={r.peak} stale={r.stale}/>
            <p>Entry {price(r.entry)} · Last {price(r.latest)} · {r.fill_source} · Last mark {time(r.marked)}{r.stale ? " · Stale" : ""}</p>
            {r.closed && <p>Closed {time(r.closed)} at {price(r.exit_price)} · {r.after_count} later snapshots</p>}
          </>}
        </article>})}
      </>}
    </>}
  </>;
}

function Comparison({primary,rows,now}) {
  const multiple = x=>x==null?"—":x.toFixed(2)+"×";
  return <section aria-label="Paper performance">
    <h2>Paper performance</h2>
    <div style={{overflowX:"auto"}}>
      <table style={{width:"100%",fontSize:12,textAlign:"right",whiteSpace:"nowrap",borderSpacing:"8px 5px"}}>
        <thead><tr><th style={{textAlign:"left"}}>Portfolio</th><th>Open</th><th>Closed</th><th>2× hits</th><th>Rate</th><th>Peak</th><th>Mark</th><th>Stale</th></tr></thead>
        <tbody>{comparison(primary,rows,now).map(x=><tr key={x.name}>
          <th scope="row" style={{textAlign:"left"}}>{/^(Fresh|Age)/.test(x.name)?"↳ ":""}{x.name}</th>
          <td>{x.open}</td><td>{x.closed}</td><td>{x.hits}/{x.n}</td><td>{x.n?(100*x.hits/x.n).toFixed(1)+"%":"—"}</td>
          <td>{multiple(x.peak)}</td><td>{multiple(x.mark)}</td><td>{x.stale}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="position-note">Primary includes {primary.closed?.length??0} recent exits. Runner and Sniper use fills from the latest 100 signals each over 7 days. Runner age is lock to signal.</p>
    <p className="position-note">2× hits and median peak use recorded peaks. Median mark uses fresh open positions only. Stale includes missing marks.</p>
  </section>;
}
