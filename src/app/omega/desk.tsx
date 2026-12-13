"use client";
import { useState, useEffect } from "react";
import { RefreshCw, ChevronDown, Search, Pause, Play, Radar, Users, ShieldAlert, Sparkles, Inbox } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { Board, Item } from "@/lib/omega/read";
import { ago, usd, xs, istTime, short } from "@/lib/ui/format";
import { Evidence } from "./evidence";

const order: Record<string, (t: Item) => number> = {
  "Omega Score": (t) => t.score ?? -1,
  "Latest buy": (t) => t.lastBuy ?? 0,
  "Market cap": (t) => t.mc ?? 0,
  Wallets: (t) => t.buyers,
  Coverage: (t) => t.coverage,
};
export function Desk({ initial }: { initial: Board | null }) {
  const [board, set] = useState(initial),
    [failed, fail] = useState(false),
    [paused, pause] = useState(false),
    [tick, reload] = useState(0);
  const [filter, select] = useState("All"),
    [search, query] = useState(""),
    [sort, by] = useState("Omega Score"),
    [limit, more] = useState(30);
  useEffect(() => {
    let controller: AbortController | undefined;
    async function update() {
      if (document.hidden || controller) return;
      const request = new AbortController();
      controller = request;
      const timer = setTimeout(() => request.abort(), 12000);
      try {
        const res = await fetch("/api/omega", {
          signal: request.signal,
          cache: "no-store",
        });
        if (!res.ok) throw Error();
        const data: Board = await res.json();
        if (!request.signal.aborted) {
          set((old) => (old && old.now > data.now ? old : data));
          fail(false);
        }
      } catch {
        if (controller) fail(true);
      } finally {
        clearTimeout(timer);
        controller = undefined;
      }
    }
    if (tick || (!paused && !initial)) void update();
    if (!paused) document.addEventListener("visibilitychange", update);
    const id = paused ? undefined : setInterval(update, 60000);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", update);
      controller?.abort();
      controller = undefined;
    };
  }, [paused, tick, initial]);
  const all = board?.items ?? [],
    now = board?.now ?? 0;
  const rows = all
    .filter(
      (t) =>
        (filter === "All" || t.state === filter) &&
        (t.symbol.toLowerCase().includes(search.trim().toLowerCase()) ||
          t.mint.includes(search.trim())),
    )
    .sort((a, b) => order[sort](b) - order[sort](a));
  const STATES = ["All", "Priority", "Watch", "Risk", "Blocked", "Pending"];
  const count = (s: string) => (s === "All" ? all.length : all.filter((t) => t.state === s).length);
  const stats: [string, number, string, typeof Radar][] = [
    ["Locked tokens", all.length, "Keel conf80 locks", Radar],
    ["Scored", all.filter((t) => t.score != null).length, "Every locked token, fallbacks labelled", Sparkles],
    ["Multi-wallet", all.filter((t) => t.recent >= 2).length, "2+ buyers in 30m", Users],
    ["Priority", count("Priority"), "Passed all checks", Sparkles],
    ["Risk flags", all.filter((t) => t.risks.length).length, "Includes blocked", ShieldAlert],
  ];
  return (
    <div className="om-desk">
      <div className="om-heading">
        <div className="om-title">
          <h1>
            <span>Ω</span> Omega Score
          </h1>
          <p>Keel-locked tokens only, ranked for review. Every input is real data or a labelled fallback. Open a row to inspect the evidence.</p>
        </div>
        <span className="om-feed">
          <i className={!paused && !failed ? "om-lit" : undefined} />
          {paused ? "Paused" : failed ? "Retrying" : "Live · 60s"}
        </span>
        <button className="om-outline" onClick={() => pause(!paused)} aria-label={paused ? "Resume live updates" : "Pause live updates"}>
          {paused ? <Play size={15} /> : <Pause size={15} />}
          {paused ? "Resume" : "Pause"}
        </button>
        <button className="om-outline" aria-label="Refresh scores" onClick={() => reload(tick + 1)}>
          <RefreshCw size={15} />
          {now ? istTime(now) + " IST" : "Refresh"}
        </button>
      </div>
      {failed && (
        <p role="alert" className="om-warn">
          Refresh failed. {board ? "Showing the last successful reading." : "Scores unavailable."}
        </p>
      )}
      <div className="om-stats">
        {stats.map(([label, n, hint, Icon]) => (
          <div key={label}>
            <span>
              <Icon size={16} />
              {label}
            </span>
            <strong>{board ? n : "—"}</strong>
            <small>{hint}</small>
          </div>
        ))}
      </div>
      <div className="om-board">
        <div className="om-toolbar">
          <div className="om-modes" role="group" aria-label="Filter by status">
            {STATES.map((st) => (
              <button key={st} aria-pressed={filter === st} onClick={() => select(st)}>
                {st}
                <sup>{count(st)}</sup>
              </button>
            ))}
          </div>
          <div className="om-tools">
            <label className="om-search">
              <Search size={15} />
              <input placeholder="Symbol or mint" aria-label="Search tokens" value={search} onChange={(e) => query(e.target.value)} />
            </label>
            <select aria-label="Sort descending" value={sort} onChange={(e) => by(e.target.value)}>
              {Object.keys(order).map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="om-list">
          <div className={"om-row om-head"}>
            {["Token", "Omega", "Status", "Market cap", "Since first seen", "Buyers · 24h", "Last buy", ""].map((x, i) => (
              <small key={i}>
                {x}
                {x === "Omega" && sort === "Omega Score" ? " ↓" : ""}
              </small>
            ))}
          </div>
          {rows.slice(0, limit).map((t) => (
            <details key={t.mint}>
              <summary className="om-row">
                <div className="om-token">
                  <Avatar label={t.symbol} src={t.image} size={36} />
                  <div>
                    <strong>{t.symbol}</strong>
                    <small>{short(t.mint)}</small>
                  </div>
                </div>
                <div className="om-score">
                  <b>{t.score ?? "—"}</b>
                  <i>
                    <em style={{ width: (t.score ?? 0) + "%" }} />
                  </i>
                  <small>{t.realCoverage}% real{t.coverage > t.realCoverage ? " · " + (t.coverage - t.realCoverage) + "% fallback" : ""}</small>
                </div>
                <span data-state={t.state}>{t.state}</span>
                <div data-label="Market cap">
                  {usd(t.mc)}
                  <small>{ago(t.priceAt, now)} old</small>
                </div>
                <div data-label="Since first seen" className={t.ratio == null ? undefined : t.ratio >= 1 ? "om-up" : "om-down"}>
                  {xs(t.ratio)}
                  <small>From {usd(t.first)}</small>
                </div>
                <div data-label="Buyers · 24h">
                  {t.buyers}
                  <small>{t.recent} in 30m</small>
                </div>
                <div data-label="Last buy">{ago(t.lastBuy, now)}</div>
                <ChevronDown size={15} />
              </summary>
              <Evidence item={t} now={now} />
            </details>
          ))}
          {!rows.length && (
            <div className="om-empty">
              <Inbox size={22} />
              <strong>{board ? "No tracked buys match this view" : failed ? "Scores unavailable" : "Loading scores…"}</strong>
              <small>{board ? "Try another status or clear the search." : "The board retries every minute."}</small>
              {board && (filter !== "All" || search) ? (
                <button className="om-outline" onClick={() => { select("All"); query(""); }}>Clear filters</button>
              ) : null}
            </div>
          )}
        </div>
        <div className="om-foot">
          <small>
            Showing {Math.min(limit, rows.length)} of {rows.length} {rows.length === 1 ? "token" : "tokens"}
          </small>
          {rows.length > limit && (
            <button className="om-outline" onClick={() => more(limit + 30)}>Show more</button>
          )}
        </div>
      </div>
      <details className="om-guide">
        <summary>How Omega v1 works</summary>
        <p>
          Research ranking out of 100. Wallet demand contributes 20, Keel confidence 15, buyer quality 30, timing and liquidity 20, manual Deepnets reviews 10 and confirmed posts plus FOMO authors 5. Only Keel-locked tokens are scored. When an input has no data it gets a labelled fallback (fallback, est, proxy or curve) with conservative points, never a blank; real and assumed data are always distinguishable, and Priority still needs a real clean review. Price and market evidence expire after 20 minutes. Positive reviews and social evidence expire after 24 hours.
        </p>
        <p>
          Priority requires 70+, two recent buyers, a complete fresh buyer reading, known liquidity and a fresh clean review with safe liquidity. Dangerous or unsafe reviews and liquidity below $5K cap the score at 29. Other risk flags cap it at 59. A score is a review priority, never a probability or trade instruction.
        </p>
      </details>
    </div>
  );
}
