import { Avatar } from "./avatar";
import {useEffect,useState} from "react";
import {replay,stats,recoveryReturn,sampledExit,snapshotInfo,sampleLabel} from "../../lib/research/opportunities.mjs";

const pct = n => Number.isFinite(n) ? (100*n).toFixed(1)+"%" : "—";
const money = n => Number.isFinite(n) ? "$"+n.toFixed(2) : "—";
const time = t => t ? new Date(t).toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) : "—";
const delay = ms => Math.round(ms/6000)/10+"m";
const horizons = {15:"15m",60:"1h",360:"6h",1440:"24h",2880:"48h",4320:"72h",10080:"7d"};

function Metric({title,values,format=pct}) {
  const {n,mean,trimmed}=stats(values);
  return <p>{title} · {n} {n<20?"exploratory":""}<br/>
    <b>{format(mean)}</b> mean · {format(trimmed)} excluding top winner</p>;
}

function Snapshot({capture}) {
  const info = snapshotInfo(capture);
  if (!info) return <p>Pre-lock snapshot · Unavailable</p>;
  return <p>Pre-lock snapshot · {info.kind} · {info.status}<br/>
    {time(capture[0])} IST · {info.age} before lock {info.stale && <strong>· Stale (&gt;2h)</strong>}<br/>
    {info.stale || info.status === "partial"
      ? "Snapshot values withheld due to age or incomplete coverage."
      : "5m buys / sells / volume · " + capture.slice(1,4).map(v=>v??"—").join(" / ")}
  </p>;
}

export function Opportunities(){
  const [data,set]=useState();
  const [book,choose]=useState("A");
  const [minutes,horizon]=useState(15);
  useEffect(()=>{
    const controller=new AbortController();
    fetch("/api/agent/opportunities",{signal:controller.signal})
      .then(r=>r.json()).then(set).catch(()=>set(null));
    return ()=>controller.abort();
  },[]);
  if(data===undefined) return <p>Loading replay…</p>;
  if(!data?.rows) return <p>{data?.disabled?"Research disabled":"Replay unavailable"}</p>;
  const rows=data.rows.filter(r=>r.books?.[book]).map(r=>({...r,...replay(r,book,minutes,data.at)}));
  const rejected=rows.filter(r=>r.episode.status==="Rejected");
  const observed=rejected.filter(r=>r.result!==null);
  const closed=rows.filter(r=>r.episode.status==="Closed");
  return <section className="replay">
    <h2>Opportunities <small>{time(data.at)} IST</small></h2>
    <RunnerStudy rows={data.study}/>
    <p>{data.version} · Showing {rows.length} locks with book {book} episodes out of {data.rows.length} tracked locks reviewed (latest 100 within 7 days).</p>
    <div className="groups">
      {["A","A0","C","I"].map(b=><button key={b} aria-pressed={b===book} onClick={()=>choose(b)}>{b}</button>)}
      <select aria-label="Time after rejection" value={minutes} onChange={e=>horizon(Number(e.target.value))}>
        {Object.entries(horizons).map(([n,label])=><option value={n} key={n}>{label}</option>)}
      </select>
    </div>
    <p>{rows.length} locks · {new Set(rows.map(r=>r.mint)).size} mints · {observed.length}/{rejected.length} rejections observed</p>
    {!rows.length && <p>No versioned episodes for this book yet.</p>}
    <div className="replay-grid">
      <b>{observed.filter(r=>r.result>=1).length} missed 2×<br/><small>{sampleLabel(observed.length)}</small></b>
      <b>{observed.filter(r=>r.result<=-0.5).length} avoided −50%<br/><small>{sampleLabel(observed.length)}</small></b>
    </div>
    <small>Research book only · Gross price at {horizons[minutes]} after rejection. Peaks, intraperiod stops and executable fills remain unknown. Primary may have entered separately.</small>
    <Metric title="Rejection to horizon" values={observed.map(r=>r.result)}/>
    <Metric title="Recovery to selected time after rejection (holding time varies)" values={observed.map(recoveryReturn)}/>
    {[false,true].map(s=><Metric key={String(s)} title={(s?"Synthetic":"Live quote")+" · closed net P&L per trade"} format={money}
      values={closed.filter(r=>r.episode.synthetic===s).map(r=>r.episode.pnl)}/>)}
    <p>Lock momentum · Gross outcome by score</p>
    {[true,false].map(high=><Metric key={String(high)} title={high?"≥ 80":"Below 80"}
      values={observed.filter(r=>r.momentum!=null && (r.momentum>=80)===high).map(r=>r.result)}/>)}
    {rows.map(r=><details key={r.mint+":"+r.id}>
      <summary><strong><Avatar token={r} compact/>{r.symbol}</strong> · {r.episode.status} · {r.result===null?(r.episode.status==="Rejected"?r.state:money(r.episode.pnl)):pct(r.result)}</summary>
      <p>Primary · {r.primary} · {r.checks.length} checks<br/>
        Research {book} · {r.episode.reason || "—"} · {time(r.episode.rejected)} IST</p>
      <p>Lock · {time(r.locked_at)} · MC {money(Number(r.mc || NaN))}<br/>
        Momentum {r.momentum??"—"} · Safety {r.safety??"—"} · Confidence {r.confidence??"—"} · A+ {r.plus==null?"—":r.plus?"Yes":"No"}</p>
      <Snapshot capture={r.capture}/>
      {r.episode.status==="Rejected" && <p>Hypothetical entry at rejection · First sampled signal through 6h · {sampledExit(r,book,data.at)}. Trail arms at 1.4×. Intraperiod path unknown.</p>}
      <p>First observed market recovery · {time(r.clear?.[0])}<br/>
        Next decision delay · {r.next?delay(r.next[0]-Date.parse(r.clear[0])):"Unresolved"}</p>
      {r.checks.map(([at,kind,reason,price,n])=><p key={at}>{time(at)} · #{n} {kind} · {price>0 && r.baseline>0?pct(price/r.baseline-1):"—"} vs lock<br/>{reason}</p>)}
      {r.entry && <p>Entry after {delay(r.entry[0]-r.locked)} · {r.exit ? time(r.exit[0])+" exit · "+r.exit[2]+" · "+money(r.exit[5])+" after "+delay(r.exit[0]-r.entry[0]) : "Exit unresolved"}</p>}
      <a href={"/tokens/"+r.mint}>Inspect token ↗</a>
    </details>)}
  </section>;
}

function RunnerStudy({rows}) {
  if (rows===undefined) return null;
  if (!rows) return <p>Runner study unavailable</p>;
  return ["tracked","sniper_source"].map(source=>
    <RunnerGroup key={source} source={source} rows={rows.filter(r=>r.source===source)}/>);
}

function RunnerGroup({rows,source}) {
  const {signals=0,entries=0,wins=0,missing=0}=rows[0]??{};
  return <details>
    <summary>Runner study · {source==="tracked"?"Tracked":"Sniper source"} · {entries ? pct(wins/entries) : "—"} hit 2× · {wins}/{entries}</summary>
    <p>7 days · {wins} closed · {entries-wins} open · {missing} missing entries · {signals-entries-missing} pending</p>
    <p>Latest 40 signals in 7 days · Synthetic only · No safety or AI approval implied.
      First positive Diamond, rank or memory price within 10m after signal. Closes at the first observed 2× or higher. Paper result freezes. Peak and latest mark keep updating from Keel snapshots. Gross moves before costs.</p>
    {rows.map(r=><details key={r.mint+r.id}>
      <summary>{r.symbol || r.mint.slice(0,6)} · {r.evidence.reasons.join(" / ")} · {r.closed ? "Closed "+pct(r.exit_price/r.entry-1) : r.entry>0 ? "Open · "+(r.latest>0?pct(r.latest/r.entry-1):"Mark unavailable") : "No sampled entry"}
        {r.entry>0 && <> · Peak {(r.peak/r.entry).toFixed(2)}×</>}</summary>
      <p>{time(r.signal_at)} IST · {r.evidence.historical ? "Previous lock" : "Agent lock"} · {r.evidence.source} · {r.evidence.waves} prior observed waves</p>
      <p>Momentum {r.evidence.momentum ?? "—"} · Buy share {pct(r.evidence.flow)} · Confidence {r.evidence.confidence ?? "—"}</p>
      {r.entry>0 && <>
        <p>Entry via {r.fill_source} {time(r.filled)} IST · Low {pct(r.trough/r.entry-1)}</p>
        {r.closed && <p>Paper close {(r.exit_price/r.entry).toFixed(2)}× at {time(r.closed)} IST · {r.after_count} later snapshots · Post-close peak {r.after_peak>0?(r.after_peak/r.entry).toFixed(2)+"×":"Pending"}</p>}
        <p>Peak {pct(r.peak/r.entry-1)} at {time(r.peak_at)} IST · Latest {r.latest>0?pct(r.latest/r.entry-1):"Unavailable"} via {r.mark_source ?? "—"} {time(r.marked)} IST {r.stale && "· Stale"}</p>
      </>}
      <a href={"/tokens/"+r.mint}>Inspect token ↗</a>
    </details>)}
  </details>;
}
