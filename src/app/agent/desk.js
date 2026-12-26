"use client";
import { Scan, Checks } from "./scan";
import { useState, useEffect } from "react";
import { policy as p } from "../../lib/rules.mjs";
const cash = (n) =>
  (n < 0 ? "−" : n > 0 ? "+" : "") + "$" + Math.abs(n).toFixed(2);
const time = (t) =>
  t ? new Date(t).toISOString().slice(11, 16) + " UTC" : "Pending";
function Water() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 600 210"
      preserveAspectRatio="none"
      className="agent-water"
    >
      {Array.from({ length: 27 }, (_, i) => (
        <path
          key={i}
          d={`M0 ${170 + i * 4} Q120 ${225 + i * 2} 250 ${131 + i * 4} T460 ${95 + i * 4} Q550 ${118 - i * 4} 620 ${14 + i * 6}`}
          stroke="currentColor"
          opacity=".38"
          strokeWidth="1"
          fill="none"
        />
      ))}
    </svg>
  );
}
function Mint({ mint }) {
  return mint && !mint.startsWith("Demo") ? (
    <a
      href={"https://dexscreener.com/solana/" + mint}
      target="_blank"
      rel="noreferrer"
    >
      {mint.slice(0, 6)}…{mint.slice(-5)} ↗
    </a>
  ) : null;
}
export default function Desk({ data: s, message }) {
  const [tab, setTab] = useState("Scan"),
    [now, tick] = useState(s.at || 0),
    [filter, choose] = useState("All");
  useEffect(() => {
    tick(Date.now());
    const id = setInterval(() => tick(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);
  const alerts = s.issues || [],
    stale = s.at && now - s.at > 300000;
  const status =
    message ||
    (stale
      ? "Cycle overdue"
      : alerts.length
        ? "Needs attention"
        : "On schedule");
  const list =
    filter === "All" ? s.events : s.events.filter((x) => x.kind === filter);
  return (
    <div className="agent-scope">
      <main>
        <header>
          <strong>
            <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
              <rect width="32" height="32" rx="10" fill="#123d39" />
              <path
                d="M6 20L17 5V19ZM19 10L26 19H19ZM6 22H26L21 26H11Z"
                fill="#bff9d2"
              />
            </svg>
            <a href="/">Keel</a>
          </strong>
          <span>Agent / Paper</span>
          <button
            className="agent-refresh"
            onClick={() => location.reload()}
            aria-label="Refresh snapshot"
          >
            ↻
          </button>
        </header>
        <div className="agent-status">
          <i className={message || stale || alerts.length ? "amber" : ""} />
          {status}
          <small>{s.at ? time(s.at) : ""}</small>
        </div>
        <section className="agent-hero">
          <Water />
          <div>Realized paper P&amp;L</div>
          <h1>{cash(s.net)}</h1>
          <div className="agent-stats">
            {[
              [s.count, "Closed"],
              [s.open.length + " / " + p.capacity, "Open"],
              [s.scanned, "Last scan"],
            ].map(([n, l]) => (
              <div key={l}>
                <b>{n}</b>
                {l}
              </div>
            ))}
          </div>
        </section>
        <nav>
          {["Scan", "Positions", "Journal", "Health"].map((x) => (
            <button key={x} aria-pressed={tab === x} onClick={() => setTab(x)}>
              {x}
              {x === "Health" && alerts.length ? " •" : ""}
            </button>
          ))}
        </nav>
        {tab === "Scan" && <Scan s={s} />}
        {tab === "Positions" && (
          <>
            <h2>
              Open positions <small>$25 each</small>
            </h2>
            {!s.open.length && (
              <article className="agent-empty">
                <b>No open positions</b>
                <p>
                  {message || stale
                    ? "Check Health for the last cycle."
                    : "The agent waits for a setup that clears every check."}
                </p>
                <button onClick={() => setTab("Journal")}>
                  See decisions →
                </button>
              </article>
            )}
            {s.open.map((x) => (
              <details key={x.mint}>
                <summary>
                  <strong>{x.symbol}</strong>
                  <small>{x.score} pts</small>
                  <b className={x.pnl < 0 ? "down" : "up"}>
                    {x.stale || stale ? "Stale" : cash(x.pnl)}
                  </b>
                </summary>
                <p>{x.reason}</p>
                <Checks q={x.facts || (x.origin ? x : null)} />
                <p>Invalidation · {x.risk}</p>
                <p>
                  Entry ${x.price.toPrecision(4)} · Last $
                  {x.last.toPrecision(4)} · Peak {x.peak.toFixed(2)}×
                </p>
                <small>
                  {x.model} · {time(x.checked)}
                </small>
                <p>
                  <Mint mint={x.mint} />
                </p>
              </details>
            ))}
            <h2>Recent exits</h2>
            {!s.closed.length && <p>No paper exits recorded.</p>}
            {s.closed.map((x) => (
              <details key={x.digest}>
                <summary>
                  <strong>{x.symbol}</strong>
                  <small>{x.exit}</small>
                  <b className={x.pnl < 0 ? "down" : "up"}>{cash(x.pnl)}</b>
                </summary>
                <p>
                  {time(x.at)} → {time(x.checked)} · Peak {x.peak.toFixed(2)}×
                </p>
                <p>{x.reason}</p>
                <Checks q={x.facts || (x.origin ? x : null)} />
                <Mint mint={x.mint} />
              </details>
            ))}
          </>
        )}
        {tab === "Journal" && (
          <>
            <h2>
              Decisions
              <select
                aria-label="Filter decisions"
                value={filter}
                onChange={(e) => choose(e.target.value)}
              >
                {["All", "Open", "Exit", "Veto", "Wait", "Skip", "Held"].map(
                  (k) => (
                    <option key={k}>{k}</option>
                  ),
                )}
              </select>
            </h2>
            {!list.length && <p>No matching decisions yet.</p>}
            {list.map((x, i) => (
              <details key={filter + i}>
                <summary>
                  <strong>{x.symbol}</strong>
                  <small>{x.kind}</small>
                  <small>{time(x.at)}</small>
                </summary>
                <p>{x.reason}</p>
                <Checks q={x.facts || (x.origin ? x : null)} />
                <Mint mint={x.mint} />
                {x.snapshot && (
                  <>
                    <p>Decision hash · SHA-256</p>
                    <code>{x.digest}</code>
                    <pre>{JSON.stringify(JSON.parse(x.snapshot), null, 2)}</pre>
                  </>
                )}
              </details>
            ))}
          </>
        )}
        {tab === "Health" && (
          <>
            <h2>Cycle health</h2>
            <article>
              {[...alerts, ...(stale ? ["No cycle in five minutes"] : [])].map(
                (a) => (
                  <p key={a} className="down">
                    {a}
                  </p>
                ),
              )}
              {[
                ["Position check · 2m", time(s.at)],
                ["Discovery · 10m", time(s.discovery)],
                ["AI reviews today", s.used + " / 12"],
                ["Last cycle", s.mode || "Pending"],
              ].map(([l, v]) => (
                <p className="agent-line" key={l}>
                  {l}
                  <b>{v}</b>
                </p>
              ))}
            </article>
            <h2>Rules · v{p.version}</h2>
            <article>
              <b>Entry</b>
              <p>
                $11K–$600K market cap, $12K liquidity minimum. Check age,
                momentum, buy flow, authorities and holder concentration.
                Require 85 points or 80 with two wallet buys. AI can veto.
              </p>
              <b>Exit</b>
              <p>
                Stop at −20%, take profit at +100%, or exit after six hours.
                Trail 25% from peak after +40%. Leave below $8K liquidity.
              </p>
            </article>
          </>
        )}
        <footer>
          Paper only · 1% assumed cost per side · No wallet signing
        </footer>
      </main>
    </div>
  );
}
