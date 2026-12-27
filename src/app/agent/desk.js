"use client";
import { Positions, PositionMetrics } from "./positions";
import { PortfolioTruth } from "./portfolio-truth";
import dynamic from "next/dynamic";
const Opportunities = dynamic(() => import("./opportunities").then(m => m.Opportunities), {
  loading: () => <p role="status">Loading replay…</p>,
});
import { Trajectories } from "./trajectory";
import { Scan, Checks } from "./scan";
import { useState, useEffect, useRef, useCallback } from "react";
import { policy as p, scoreCard, counterfactuals } from "../../lib/rules.mjs";
const IST_OFFSET_MS = 330 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
import { cash } from "./metadata.mjs";
import { Avatar, TokenImages } from "./avatar";
const time = (t) => {
  if (!t) return "Pending";
  const d = new Date(Number(t) + IST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "Pending";
  return d.toISOString().slice(11, 16) + " IST";
};
const dateTime = (t) => {
  if (!t) return "Pending";
  const d = new Date(Number(t) + IST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "Pending";
  const iso = d.toISOString();
  return iso.slice(8, 10) + " " + MONTHS[d.getUTCMonth()] + " " + iso.slice(11, 16) + " IST";
};
import {
  Sailboat,
  RefreshCw,
  ScanLine,
  Layers,
  BookOpen,
  Activity,
  BrainCircuit,
  ArrowRight,
  ShieldCheck,
  History,
  ChevronRight,
  Radio,
  Radar,
  ChartNoAxesCombined,
} from "lucide-react";

const scenario = (n) => (Number.isFinite(n) ? cash(n) : "—");
// Counterfactual P&L beside the actual outcome: 2x target, observed peak, stop-out.
function Scenarios({ x }) {
  const c = counterfactuals(x);
  return (
    <p className="agent-scenarios" aria-label="Counterfactual P&L scenarios">
      <span>Actual <b className={x.pnl < 0 ? "down" : "up"}>{Number.isFinite(x.pnl) ? cash(x.pnl) : "—"}</b></span>
      <span>2x target <b className={c.target < 0 ? "down" : "up"}>{scenario(c.target)}</b></span>
      <span>Peak <b className={c.peak == null ? "" : c.peak < 0 ? "down" : "up"}>{scenario(c.peak)}</b></span>
      <span>Stop-out <b className={c.stop < 0 ? "down" : "up"}>{scenario(c.stop)}</b></span>
    </p>
  );
}
const mult = (n) => (Number.isFinite(n) ? n.toFixed(2) + "×" : "—");
// Post-2x observation recorded after a Target exit booked its profit.
function PostTarget({ x }) {
  if (!x || x.exit !== "Target" || !Number.isFinite(x.postPeak)) return null;
  return (
    <p className="agent-post-target">
      After 2x · peak <b>{mult(x.postPeak)}</b>
      {x.postPeakAt ? " at " + dateTime(x.postPeakAt) : ""} · last <b>{mult(x.postLastRatio)}</b>
      {x.postChecked ? " · checked " + dateTime(x.postChecked) : ""}
    </p>
  );
}
const tabs = { Watch: Radar, Scan: ScanLine, Positions: Layers, Journal: BookOpen, Opportunities: ChartNoAxesCombined, Health: Activity };

function Overview({ s, status, stale, message, setTab }) {
  const scan = s.scan || [];
  const waiting = scan.filter((x) => x.kind === "Wait" && x.retry);
  const blocked = waiting.find((x) => x.reason === "Model unavailable");
  const open = s.open.length;
  const headline = !s.at
    ? "Awaiting first cycle"
    : stale
      ? "Cycle overdue"
      : blocked
        ? "AI review unavailable"
        : open
          ? "Monitoring " + open + " position" + (open === 1 ? "" : "s")
          : waiting.length
            ? "Watching " + waiting.length + " setup" + (waiting.length === 1 ? "" : "s")
            : "Waiting for a setup";
  const focus = blocked || waiting[0];
  const q = focus?.facts;
  const dollars = (n) => "$" + Math.round(n).toLocaleString("en-US");
  const blocker =
    focus?.reason === "Thin liquidity" && Number.isFinite(q?.liq)
      ? focus.symbol +
        " has " +
        dollars(q.liq) +
        " in liquidity. Entry requires " +
        dollars(p.depth) +
        "."
      : focus?.reason?.startsWith("Score ") && q?.safety === "Passed"
        ? focus.symbol +
          " passed safety but scored " +
          scoreCard(q).score +
          " of " +
          scoreCard(q).threshold +
          " required points."
        : focus?.symbol + " is waiting for another check. " + focus?.reason + ".";
  const explanation = !s.at
    ? "Once a cycle is recorded, its checks and decisions will appear here."
    : stale
      ? "This snapshot is more than five minutes old. Check cycle health before relying on it."
      : blocked
        ? blocked.symbol + " cleared the entry rules. No valid AI review was available."
        : focus
          ? blocker
          : open
            ? "Tracking price, liquidity and exit conditions every two minutes."
            : scan.length
              ? "No new entry cleared all checks in the last scan."
              : "No eligible locks in the last scan. New locks are checked every five minutes.";
  return (
    <>
      <section className="brain-panel" aria-label="Agent overview">
        <svg className="orb" viewBox="-100 -100 200 200" aria-hidden="true">
          <defs>
            <linearGradient id="orbit" x2="1" y2="1">
              <stop stopColor="#e1ffab"/><stop offset=".5" stopColor="#94febc"/><stop offset="1" stopColor="#41a9ff"/>
            </linearGradient>
          </defs>
          <g fill="none" stroke="url(#orbit)">
            {[80,94].map(r=><circle key={r} r={r} strokeDasharray="1 5" opacity=".45"/>)}
            {Array.from({length:36},(_,i)=><ellipse key={i} rx="68" ry={22+10*Math.sin(i*Math.PI/9)}
              transform={`rotate(${i*5})`} strokeWidth=".95" opacity=".76"/>)}
          </g>
          <circle r="9" fill="#c9ff94"/><circle cx="80" r="3" fill="#92edff"/>
        </svg>
        <div className="agent-copy">
          <div className="eyebrow">
            <BrainCircuit size={17} /> Agent activity
          </div>
          <h1>{headline}</h1>
          <p>{explanation}</p>
          <div className="agent-signals">
            <button className="signal" onClick={() => setTab("Health")}>
              <i className={message || stale || s.issues?.length ? "amber" : ""} />
              {status}
              <ChevronRight size={14} />
            </button>
            {s.at > 0 && <small>{time(s.at)}</small>}
          </div>
        </div>
      </section>
    </>
  );
}
function ProviderTrace({ routes }) {
  if (!routes?.length) return null;
  return (
    <details className="provider-trace">
      <summary>AI routes · {routes.length}</summary>
      {routes.map((r) => (
        <p key={r.name}>
          <b>{r.name}</b> · {r.status ? "HTTP " + r.status + " · " : ""}
          {r.code.replaceAll("_", " ")}
          {r.until ? " · retry after " + dateTime(r.until) : ""}
        </p>
      ))}
    </details>
  );
}
function Memory({ s, setTab }) {
  const events = s.events || [];
  return (
    <aside className="memory">
      <section>
        <h2>
          <History size={18} />
          Decision feed
        </h2>
        {!events.length && <p>Decisions will appear here after the first token check.</p>}
        <ol>
          {events.slice(0, 5).map((x, i) => (
            <li key={i} data-state={x.kind}>
              <div>
                <b><Avatar token={x} compact/>{x.symbol || x.mint?.slice(0, 6)}</b>
                <time title={dateTime(x.at)}>{time(x.at)}</time>
              </div>
              <p>
                <span>{x.kind}</span> · {x.reason || "Decision recorded"}
              </p>
              <ProviderTrace routes={x.facts?.routesLog} />
            </li>
          ))}
        </ol>
        <button className="text-action" onClick={() => setTab("Journal")}>
          View Primary decisions <ArrowRight size={15} />
        </button>
      </section>
      <section>
        <h2>
          <Radio size={18} />
          Cycle monitor
        </h2>
        {[
          ["Last scan", time(s.discovery)],
          ["Research", s.research?.status ?? "Disabled"],
          ["Last cycle", time(s.at)],
          ["AI reviews today", s.used + " / 12"],
        ].map(([k, v]) => (
          <p className="agent-line" key={k}>
            {k}
            <b>{v}</b>
          </p>
        ))}
        {s.lastReview && (
          <>
            <small>
              Last AI review · {s.lastReview.symbol} · {dateTime(s.lastReview.at)}
            </small>
            <ProviderTrace routes={s.lastReview.routesLog} />
          </>
        )}
        <button className="text-action" onClick={() => setTab("Health")}>
          Health & rules <ArrowRight size={15} />
        </button>
      </section>
    </aside>
  );
}
function Mint({ mint }) {
  return mint && !mint.startsWith("Demo") ? (
    <a href={"https://dexscreener.com/solana/" + mint} target="_blank" rel="noreferrer">
      {mint.slice(0, 6)}…{mint.slice(-5)} ↗
    </a>
  ) : null;
}
export default function Desk({ images = {}, data: initialData, message: initialMessage, initialHistory, initialExits }) {
  // Live snapshot: starts from the server render, then polls /api/agent/state every 30s
  // while the tab is visible, and immediately when the tab becomes visible again.
  const [s, setLive] = useState(initialData);
  const [message, setMessage] = useState(initialMessage);
  const [liveError, setLiveError] = useState(false);
  const liveBusy = useRef(false);
  const refreshLive = useCallback(async () => {
    if (liveBusy.current || (typeof document !== "undefined" && document.hidden)) return;
    liveBusy.current = true;
    try {
      const r = await fetch("/api/agent/state", { cache: "no-store" });
      const body = await r.json();
      if (!r.ok || !body?.state) throw Error();
      setLive((prev) => (body.state.at && prev.at && body.state.at < prev.at ? prev : body.state));
      setMessage(body.message || "");
      setLiveError(false);
    } catch {
      setLiveError(true);
    } finally {
      liveBusy.current = false;
    }
  }, []);
  useEffect(() => {
    const id = setInterval(refreshLive, 30000);
    const onVisible = () => { if (!document.hidden) refreshLive(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refreshLive]);
  const [book, selectBook] = useState("Primary");
  const [tab, setTab] = useState("Watch"),
    [now, tick] = useState(s.at || 0),
    [filter, choose] = useState("All");

  const hasDbHistory = Boolean(initialHistory && Array.isArray(initialHistory.items));
  const [journal, setJournal] = useState(() =>
    hasDbHistory
      ? initialHistory
      : { items: s.events || [], total: (s.events || []).length, hasMore: false },
  );
  const [loadingJournal, setLoadingJournal] = useState(false);

  const [exitsHistory, setExitsHistory] = useState(() =>
    initialExits && Array.isArray(initialExits.items)
      ? initialExits
      : { items: [], total: (s.closed || []).length, hasMore: false },
  );
  const [loadingExits, setLoadingExits] = useState(false);

  // Keep the journal and exit history current when a newer cycle lands, without
  // discarding pages the user loaded with "Load more".
  const seenCycle = useRef(initialData.at || 0);
  useEffect(() => {
    if (!hasDbHistory || !s.at || s.at === seenCycle.current) return;
    seenCycle.current = s.at;
    let cancelled = false;
    (async () => {
      try {
        const [j, x] = await Promise.all([
          fetch("/api/agent/history?type=events&kind=" + encodeURIComponent(filter) + "&limit=50&offset=0", { cache: "no-store" }),
          fetch("/api/agent/history?type=exits&limit=50&offset=0", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (j.ok) {
          const next = await j.json();
          setJournal((prev) => (prev.items.length > 50 ? { ...prev, total: next.total ?? prev.total } : next));
        }
        if (x.ok) {
          const next = await x.json();
          setExitsHistory((prev) => (prev.items.length > 50 ? { ...prev, total: next.total ?? prev.total } : next));
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [s.at, filter, hasDbHistory]);

  useEffect(() => {
    tick(Date.now());
    const id = setInterval(() => { if (!document.hidden) tick(Date.now()); }, 15000);
    return () => clearInterval(id);
  }, []);

  async function onFilterChange(nextKind) {
    choose(nextKind);
    if (!hasDbHistory) return;
    setLoadingJournal(true);
    try {
      const r = await fetch(
        "/api/agent/history?type=events&kind=" +
          encodeURIComponent(nextKind) +
          "&limit=50&offset=0",
      );
      if (r.ok) setJournal(await r.json());
    } finally {
      setLoadingJournal(false);
    }
  }

  async function loadMoreJournal() {
    if (!hasDbHistory || loadingJournal || !journal.hasMore) return;
    setLoadingJournal(true);
    try {
      const r = await fetch(
        "/api/agent/history?type=events&kind=" +
          encodeURIComponent(filter) +
          "&limit=50&offset=" +
          journal.items.length,
      );
      if (r.ok) {
        const next = await r.json();
        setJournal((prev) => ({
          ...next,
          items: [...prev.items, ...(next.items || [])],
        }));
      }
    } finally {
      setLoadingJournal(false);
    }
  }

  async function loadMoreExits() {
    if (loadingExits || !exitsHistory.hasMore) return;
    setLoadingExits(true);
    try {
      const r = await fetch(
        "/api/agent/history?type=exits&limit=50&offset=" + exitsHistory.items.length,
      );
      if (r.ok) {
        const next = await r.json();
        setExitsHistory((prev) => ({
          ...next,
          items: [...prev.items, ...(next.items || [])],
        }));
      }
    } finally {
      setLoadingExits(false);
    }
  }

  function showSection(name) {
    setTab(name);
    window.scrollTo(0,0);
  }

  const alerts = s.issues || [],
    stale = s.at && now - s.at > 300000;
  const status =
    message || (stale ? "Cycle overdue" : alerts.length ? "Needs attention" : "On schedule");

  const list = hasDbHistory
    ? journal.items
    : filter === "All"
      ? s.events
      : s.events.filter((x) => x.kind === filter);

  // Merge state.closed (rich recent exits) with older exits from keel_cycles by entry digest/at
  const seenClosed = new Set(
    (s.closed || []).map((x) => (x.digest ? x.digest : x.mint + ":" + x.checked)),
  );
  const extraExits = (exitsHistory.items || []).filter((x) => {
    const key = x.entry ? x.entry : x.mint + ":" + x.at;
    return !seenClosed.has(key);
  });
  const allExitsCount = Math.max(s.count || 0, exitsHistory.total || 0, (s.closed || []).length);

  return (
    <TokenImages.Provider value={images}>
    <div className="agent-scope">
      <main>
        <header>
          <a href="/" aria-label="Keel home">
            <Sailboat size={27} />
            Keel
          </a>
          <span className="brand-divider">/</span>
          <b>Agent</b>
          <span className="paper-tag">
            <ShieldCheck size={15} />
            Paper trading
          </span>
          <small>{s.at ? "Updated " + time(s.at) + (now > s.at ? " · " + Math.max(0, Math.round((now - s.at) / 60000)) + "m ago" : "") : "No snapshot"}{liveError ? " · refresh failed" : ""}</small>
          <button
            className="agent-refresh"
            onClick={() => refreshLive()}
            aria-label="Refresh snapshot"
          >
            <RefreshCw size={17} />
          </button>
        </header>
            <nav aria-label="Agent sections">
              {Object.entries(tabs).map(([x, Icon]) => (
                <button key={x} aria-pressed={tab === x} onClick={() => showSection(x)}>
                  <Icon size={17} />
                  {x === "Opportunities" ? "Replay" : x}
                  {x === "Health" && alerts.length > 0 && <i className="amber" />}
                </button>
              ))}
            </nav>
        {tab==="Watch" && <div className="summary-band">
          <Overview s={s} status={status} message={message} stale={stale} setTab={showSection} />
          <PortfolioTruth state={s} now={now} />
        </div>}
        <div className="agent-workspace">
          <div className="agent-content">
            <div className="agent-tab" key={tab}>
              {tab === "Watch" && <Trajectories events={initialHistory?.items ?? s.events ?? []} now={now} s={s} navigate={showSection} />}
              {tab === "Scan" && <Scan s={s} now={now} />}
              {tab === "Opportunities" && <Opportunities />}
              {tab === "Positions" && (
                <Positions primary={s} book={book} select={selectBook} open={s.open.length}>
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
                      <button onClick={() => setTab("Journal")}>See decisions →</button>
                    </article>
                  )}
                  {s.open.map((x) => (
                    <details key={x.mint}>
                      <summary>
                        <strong><Avatar token={x} compact/>{x.symbol}</strong>
                        <small>{x.score} pts</small>
                        <b className={x.pnl < 0 ? "down" : "up"}>
                          {x.stale || stale ? "Stale" : cash(x.pnl)}
                        </b>
                      </summary>
                      <PositionMetrics entry={x.price} latest={x.last} mc={x.mc} peak={x.peak*x.price} stale={x.stale || stale} primary />
                      <p>{x.reason}</p>
                      <ProviderTrace routes={x.facts?.routesLog} />
                      <Checks q={x.facts || (x.origin ? x : null)} />
                      <p>Invalidation · {x.risk}</p>
                      <p>
                        Entry ${x.price.toPrecision(4)} · Last ${x.last.toPrecision(4)} · Peak{" "}
                        {x.peak.toFixed(2)}×
                      </p>
                      <Scenarios x={x} />
                      <small>
                        {x.model} · {time(x.checked)}
                      </small>
                      <p>
                        <Mint mint={x.mint} />
                      </p>
                    </details>
                  ))}
                  <h2>
                    Exits <small>{allExitsCount} total</small>
                  </h2>
                  {!s.closed.length && !extraExits.length && <p>No paper exits recorded.</p>}
                  {s.closed.map((x) => (
                    <details key={x.digest || x.mint + ":" + x.checked}>
                      <summary>
                        <strong><Avatar token={x} compact/>{x.symbol}</strong>
                        <small>{x.exit}</small>
                        <b className={x.pnl < 0 ? "down" : "up"}>{cash(x.pnl)}</b>
                      </summary>
                      <p>
                        {dateTime(x.at)} → {dateTime(x.checked)} · Peak {x.peak.toFixed(2)}×
                      </p>
                      <Scenarios x={x} />
                      <PostTarget x={x} />
                      <p>{x.reason}</p>
                      <ProviderTrace routes={x.facts?.routesLog} />
                      <Checks q={x.facts || (x.origin ? x : null)} />
                      <Mint mint={x.mint} />
                    </details>
                  ))}
                  {extraExits.map((x, i) => (
                    <details key={(x.entry || x.mint) + ":" + x.at + ":" + i}>
                      <summary>
                        <strong><Avatar token={x} compact/>{x.symbol}</strong>
                        <small>{x.reason}</small>
                        <b className={x.pnl < 0 ? "down" : "up"}>
                          {Number.isFinite(x.pnl) ? cash(x.pnl) : "—"}
                        </b>
                      </summary>
                      <p>
                        {x.openedAt ? dateTime(x.openedAt) + " → " : ""}
                        {dateTime(x.at)}
                        {Number.isFinite(x.peak) ? " · Peak " + x.peak.toFixed(2) + "×" : ""}
                      </p>
                      <Scenarios x={x} />
                      <Mint mint={x.mint} />
                    </details>
                  ))}
                  {(s.postTrack || []).some(
                    (t) => !(s.closed || []).some((c) => (c.digest || c.mint + ":" + c.checked) === (t.digest || t.mint + ":" + t.checked)),
                  ) && (
                    <>
                      <h2>
                        After 2x <small>booked winners still tracked</small>
                      </h2>
                      {(s.postTrack || [])
                        .filter(
                          (t) => !(s.closed || []).some((c) => (c.digest || c.mint + ":" + c.checked) === (t.digest || t.mint + ":" + t.checked)),
                        )
                        .map((t) => (
                          <details key={"post:" + (t.digest || t.mint + ":" + t.checked)}>
                            <summary>
                              <strong><Avatar token={t} compact/>{t.symbol}</strong>
                              <small>Target · booked</small>
                              <b className={t.pnl < 0 ? "down" : "up"}>{cash(t.pnl)}</b>
                            </summary>
                            <p>
                              {dateTime(t.at)} → {dateTime(t.checked)} · Peak at exit {mult(t.peak)}
                            </p>
                            <PostTarget x={t} />
                            <Mint mint={t.mint} />
                          </details>
                        ))}
                    </>
                  )}
                  {exitsHistory.hasMore && (
                    <button
                      onClick={loadMoreExits}
                      disabled={loadingExits}
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {loadingExits ? "Loading older exits…" : "Load older exits"}
                    </button>
                  )}
                </Positions>
              )}
              {tab === "Journal" && (
                <Positions journal book={book} select={selectBook} open={s.open.length}>
                  <h2>
                    Primary decisions{" "}
                    <small>
                      {list.length}
                      {hasDbHistory ? " / " + journal.total : ""}
                    </small>
                    <select
                      aria-label="Filter decisions"
                      value={filter}
                      onChange={(e) => onFilterChange(e.target.value)}
                    >
                      {["All", "Open", "Exit", "Veto", "Wait", "Skip", "Held"].map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </h2>
                  {!list.length && (
                    <p>{loadingJournal ? "Loading decisions…" : "No matching decisions yet."}</p>
                  )}
                  {list.map((x, i) => (
                    <details key={filter + ":" + (x.digest || x.mint || i) + ":" + x.at + ":" + i}>
                      <summary>
                        <strong><Avatar token={x} compact/>{x.symbol}</strong>
                        <small>{x.kind}</small>
                        <small>{dateTime(x.at)}</small>
                      </summary>
                      <p>{x.reason}</p>
                      {x.kind === "Exit" && <Scenarios x={x} />}
                      <ProviderTrace routes={x.facts?.routesLog} />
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
                  {hasDbHistory && journal.hasMore && (
                    <button
                      onClick={loadMoreJournal}
                      disabled={loadingJournal}
                      style={{ width: "100%", marginTop: 8 }}
                    >
                      {loadingJournal
                        ? "Loading more…"
                        : "Load more (" + (journal.total - list.length) + " remaining)"}
                    </button>
                  )}
                </Positions>
              )}
              {tab === "Health" && (
                <>
                  {s.research?.last_error && <p className="down">Research · {s.research.last_error}</p>}
                  <h2>Cycle health</h2>
                  <article>
                    {[...alerts, ...(stale ? ["No cycle in five minutes"] : [])].map((a) => (
                      <p key={a} className="down">
                        {a}
                      </p>
                    ))}
                    {[
                      ["Position check · 2m", time(s.at)],
                      ["Discovery · 5m", time(s.discovery)],
                      ["AI reviews today", s.used + " / 12"],
                      ["Last cycle", s.mode || "Pending"],
                    ].map(([l, v]) => (
                      <p className="agent-line" key={l}>
                        {l}
                        <b>{v}</b>
                      </p>
                    ))}
                  </article>
                  <h2>Research · {s.research?.status ?? "Disabled"}</h2>
                  {s.research?.estimated_bytes != null && (
                    <article>
                      <p className="agent-line">Estimated today · UTC<b>{(s.research.estimated_bytes/1e6).toFixed(2)} / 250 MB</b></p>
                      <p className="agent-line">Writes<b>{s.research.rows_written} rows · {(s.research.write_bytes/1e6).toFixed(2)} MB</b></p>
                      <p className="agent-line">Jupiter 200 / 429<b>{s.research.http_200} / {s.research.http_429}</b></p>
                      <p className="agent-line">Synthetic fills<b>{s.research.synthetic}</b></p>
                      <a className="text-action" href="/api/agent/research">Portfolio summary · JSON</a>
                    </article>
                  )}
                  <h2>Rules · v{p.version}</h2>
                  <article>
                    <b>Entry</b>
                    <p>
                      $11K–$600K market cap, ${p.depth / 1000}K liquidity minimum. Check age, momentum, buy flow,
                      authorities and holder concentration. Require 85 points or 80 with two
                      qualifying wallets. AI can support, wait or veto.
                    </p>
                    <b>Exit</b>
                    <p>
                      Observe first: no −20% stop, no six-hour exit and no trailing stop. Book
                      profit at +100% (2×), then keep tracking the price for up to 7 days. Leave
                      below $8K liquidity. Open positions are uncapped.
                    </p>
                  </article>
                </>
              )}
            </div>
          </div>
          <Memory s={s} setTab={name=>{selectBook("Primary");showSection(name)}} />
        </div>
        <footer>Paper only · No wallet signing · Simulated fills · Times in IST</footer>
      </main>
    </div>
    </TokenImages.Provider>
  );
}
