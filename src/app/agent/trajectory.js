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

function Card({ row, now }) {
  const history = (row.history || []).map(observe);
  const latest = history[0];
  const [at, price, mc, attempt] = row.decision || [];
  const retry = retryLabel(row, now);
  return <details className="keel-track">
    <summary>
      <span><strong>{row.symbol || row.mint.slice(0,8)}</strong> · {row.status === "Open" ? "Entered" : row.status}
        <small>Lock MC {usd(row.mc)} → Check {usd(mc)}</small>
        <small>Decision · {time(at || row.ran_at)} IST · {row.last_reason || "Pending"}</small>
        <small>Observation · {latest ? time(latest.at) + " IST · " + latest.blocker : "Unavailable"}</small>
        {latest?.cleared && <small className="up">Cleared in observation · {latest.cleared}</small>}
        {retry && <small>{retry}</small>}
      </span>
      <span><b className={latest?.gain > 0 ? "up" : latest?.gain < 0 ? "down" : ""}>{pct(latest?.gain)}</b>
        <small>vs lock</small><small>Details ⌄</small></span>
      {latest && <span className="memory-stats">
        <span>Liquidity<b>{pct(latest.depth)}</b>vs lock</span>
        <span>Volume<b>{pct(latest.volume)}</b>vs prior</span>
        <span>Buy share<b>{latest.flow == null ? "—" : latest.flow+"%"}</b>{pct(latest.delta," pp")}</span>
      </span>}
    </summary>
    <p>Keel lock · {time(row.locked_at)} IST<br/>
      MC {usd(row.mc)} · Price {usd(row.price)} · Liquidity {usd(row.liq)}</p>
    <p>Last decision {attempt && "· Check " + attempt}<br/>
      MC {usd(mc)} · Price {usd(price)} · {pct(extension(price,row.price))} vs lock</p>
    <p>Observation only · Market recovery does not approve safety, score or AI review.</p>
    <ol aria-label="Recent observations, newest first">
      {history.map(h => <li key={h.at}>
        <strong>{time(h.at)} IST · {h.blocker}</strong>
        <small>Price {usd(h.price)} ({pct(h.gain)}) · Liquidity {usd(h.liq)} ({pct(h.depth)}) vs lock</small>
        <small>Volume {usd(h.vol)} ({pct(h.volume)}) · Buy share {h.flow == null ? "—" : h.flow+"%"} ({pct(h.delta," pp")}) vs prior sample</small>
      </li>)}
    </ol>
    <a href={"/tokens/"+row.mint}>Inspect {row.mint.slice(0,6)}…{row.mint.slice(-4)} ↗</a>
  </details>;
}

export function Trajectories({ now }) {
  const [rows, setRows] = useState(undefined);
  const [expanded, expand] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/agent/trajectory", { signal: controller.signal });
        setRows(response.ok ? await response.json() : null);
      } catch { if (!controller.signal.aborted) setRows(null); }
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => { clearInterval(timer); controller.abort(); };
  }, []);
  if (rows === undefined) return <p role="status">Loading candidate memory…</p>;
  if (!rows) return <p>Trajectory feed unavailable. Last scan below.</p>;
  if (!rows.length) return <p>Candidate memory · No recent tracked locks available.</p>;
  const waiting = rows.filter(r => r.status === "Wait").length;
  const observed = rows.filter(r => r.history?.length).length;
  const visible = expanded ? rows : rows.slice(0, 3);
  return <section id="memory" className="memory-board">
    <h2>Candidate memory <small>Last 24h · IST</small></h2>
    <div className="memory-counts">
      <span><b>{waiting}</b> waiting</span>
      <span><b>{observed}</b> observed</span>
      <span><b>{rows.length}</b> recent locks</span>
    </div>
    <div className="memory-grid">
    {visible.map(row =>
      <Card key={row.mint+":"+row.id} row={row} now={now}/>)}
    </div>
    {rows.length > 3 && <button className="memory-toggle" onClick={() => expand(!expanded)}
      aria-expanded={expanded}>{expanded ? "Show fewer" : "View all "+rows.length+" locks"}</button>}
  </section>;
}
