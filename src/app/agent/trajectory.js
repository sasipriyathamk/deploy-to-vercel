import { cash } from "./metadata.mjs";
import { Avatar } from "./avatar";
import { ChevronDown, ArrowUpRight, Radar } from "lucide-react";
import { lockTrail } from "./trail.mjs";
import { Scan, DecisionPath } from "./scan";
import { useEffect, useState } from "react";
import { extension, observe, retryLabel } from "../../lib/research/trajectory.mjs";

const time = value => value ? new Date(value).toLocaleString("en-GB", {
  timeZone: "Asia/Kolkata", day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit"
}) : "—";
const usd = v => v == null ? "—" : "$" + Number(v).toLocaleString("en-US", {
  maximumSignificantDigits: 5
});
const pct = (v, unit="%") => Number.isFinite(v)
  ? (v > 0 ? "+" : "") + v.toFixed(1) + unit : "—";

function Trend({ samples }) {
  const points = samples.slice(0, 32).reverse();
  if (points.length < 2 || points.some(h => !Number.isFinite(h.gain))) return null;
  const values = points.map(h => h.gain);
  const min = Math.min(...values), range = Math.max(...values)-min;
  return <svg width="84" height="32" viewBox="0 0 84 32" role="img" aria-label="Price change by observation, oldest first">
    <polyline fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"
      points={values.map((v,i) => [2+80*i/(values.length-1),range ? 29-26*(v-min)/range : 16].join(",")).join(" ")}/>
  </svg>;
}

function Card({ row, now, events }) {
  const [expanded, setExpanded] = useState(false);
  const { checks, exit } = lockTrail(events, row);
  const last = checks.at(-1);
  const history = (row.history || []).map(observe);
  const latest = history[0];
  const [at, price, mc, attempt] = row.decision || [];
  const retry = retryLabel(row, now);
  return <details className="keel-track" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>
      <span className="identity">
        <Avatar token={row} />
        <span><strong>{row.symbol || row.mint.slice(0,8)}</strong>
          <small>{row.mint.slice(0,4)}…{row.mint.slice(-4)}</small></span>
      </span>
      <span className="verdict"><b className="decision" data-state={row.status}>{exit ? "Closed" : row.status==="Open"?"Entered":row.status}</b>
        <small>{exit?.reason || row.last_reason || "Pending"}</small>
        {retry && <small className="retry">{retry}</small>}
      </span>
      <span className="movement" data-direction={Math.sign(latest?.gain || 0)}>
        <Trend samples={history}/>
        <span><b>{pct(latest?.gain)}</b><small>vs lock</small></span>
      </span>
      <ChevronDown size={16}/>
    </summary>
    {expanded && <div className="trace">
    <p><b>Lock</b> · {time(row.locked_at)} IST</p>
    <p>MC {usd(row.mc)} · Price {usd(row.price)} · Liquidity {usd(row.liq)}</p>
    <p><b>Decision</b> · {time(at || row.ran_at)} IST · {row.last_reason || "Pending"}</p>
    <p>{attempt && "Check "+attempt+" · "}MC {usd(mc)} · Price {usd(price)} · {pct(extension(price,row.price))} vs lock</p>
    {checks.length>0 && <>
      <p><b>Recent journal</b> · {checks.length} matching checks</p>
      {checks.map(e=><p key={e.at}>{time(e.at)} IST · {e.kind} · {e.reason}</p>)}
      {last.at===at && <DecisionPath entry={last}/>}
      {exit && <p><b>Exit</b> · {time(exit.at)} IST · {exit.reason} · {cash(exit.pnl)}</p>}
    </>}
    <p><b>Observation</b> · {latest ? time(latest.at)+" IST · "+latest.blocker : "Unavailable"}</p>
    {latest?.cleared && <p className="up">Cleared in observation · {latest.cleared}</p>}
    {latest && <div className="memory-stats">
      <span>Liquidity<b>{pct(latest.depth)}</b>vs lock</span>
      <span>Volume<b>{pct(latest.volume)}</b>vs prior</span>
      <span>Buy share<b>{latest.flow == null ? "—" : latest.flow+"%"}</b>{pct(latest.delta," pp")}</span>
    </div>}
    <p>Observation only · Market recovery does not approve safety, score or AI review.</p>
    <ol aria-label="Recent observations, newest first">
      {history.map(h => <li key={h.at}>
        <strong>{time(h.at)} IST · {h.blocker}</strong>
        <small>Price {usd(h.price)} ({pct(h.gain)}) · Liquidity {usd(h.liq)} ({pct(h.depth)}) vs lock</small>
        <small>Volume {usd(h.vol)} ({pct(h.volume)}) · Buy share {h.flow == null ? "—" : h.flow+"%"} ({pct(h.delta," pp")}) vs prior sample</small>
      </li>)}
    </ol>
    <a className="text-action" href={"/tokens/"+row.mint}>Token details <ArrowUpRight size={14}/></a>
    </div>}
  </details>;
}

export function Trajectories({ now, s, navigate, events }) {
  const [rows, setRows] = useState(undefined);
  const [group, setGroup] = useState("All");
  const [expanded, expand] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/agent/trajectory", { signal: controller.signal, cache: "no-store" });
        setRows(response.ok ? await response.json() : null);
      } catch { if (!controller.signal.aborted) setRows(null); }
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); controller.abort(); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  if (rows === undefined) return <p role="status">Loading candidate memory…</p>;
  if (!rows?.length) return <><p>{rows ? "No tracked locks in the past day." : "Observation feed unavailable. Showing the last scan."}</p><Scan s={s} now={now}/></>;
  const groups = {
    All: rows,
    Waiting: rows.filter(r => r.status==="Wait"),
    Entered: rows.filter(r => ["Open","Closed"].includes(r.status)),
    Other: rows.filter(r => !["Wait","Open","Closed"].includes(r.status)),
  };
  const filtered = groups[group];
  return <section className="watchlist">
    <h2><Radar size={20}/>Candidate watch <small>Last 24h · IST</small></h2>
    <div className="groups">
      {Object.entries(groups).map(([name,list])=><button key={name} aria-pressed={group===name}
        onClick={()=>{setGroup(name);expand(false)}}>{name} {list.length}</button>)}
    </div>
    <div className="watch-head"><span>Token</span><span>Last decision</span><span>Observed move</span></div>
    {(expanded ? filtered : filtered.slice(0,6)).map(row=><Card events={events} key={row.mint+":"+row.id} row={row} now={now}/>)}
    {!filtered.length && <p>No candidates in this group.</p>}
    {filtered.length>6 && <button className="memory-toggle" onClick={()=>expand(!expanded)} aria-expanded={expanded}>
      {expanded ? "Show fewer" : "Show all "+filtered.length}</button>}
    <button className="text-action" onClick={()=>navigate("Scan")}>Inspect latest entry checks <ArrowUpRight size={15}/></button>
  </section>;
}
