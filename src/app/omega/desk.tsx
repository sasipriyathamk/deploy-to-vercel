"use client";
import { useState, useEffect, useRef } from "react";
import { Activity, RefreshCw, ChevronDown, Search } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { sorts, type View } from "@/lib/omega/board";
import { ago, usd, xs, istTime, short } from "@/lib/ui/format";
import { Evidence } from "./evidence";
import css from "./omega.module.css";

export function Desk({ initial }: { initial: View | null }) {
  const [board, set] = useState(initial),
    [failed, fail] = useState(!initial),
    [paused, pause] = useState(false),
    [tick, reload] = useState(0);
  const [filter, select] = useState("All"),
    [search, query] = useState(""),
    [sort, by] = useState("Omega Score"),
    [page, go] = useState(0);
  const first = useRef(true);
  const params = new URLSearchParams({
    sort,
    state: filter,
    q: search,
    page: String(page),
  }).toString();
  const [loading, wait] = useState(false);
  useEffect(() => {
    let controller: AbortController | undefined;
    async function update() {
      if (document.hidden || controller) return;
      const request = new AbortController();
      controller = request;
      wait(true);
      const timer = setTimeout(() => request.abort(), 12000);
      try {
        const res = await fetch("/api/omega?" + params, {
          signal: request.signal,
          cache: "no-store",
        });
        if (!res.ok) throw Error();
        const data: View = await res.json();
        if (!request.signal.aborted) {
          set(data);
          fail(false);
        }
      } catch {
        if (controller) fail(true);
      } finally {
        if (controller) wait(false);
        clearTimeout(timer);
        controller = undefined;
      }
    }
    const start =
      first.current && initial ? undefined : setTimeout(update, 220);
    first.current = false;
    if (!paused) document.addEventListener("visibilitychange", update);
    const id = paused ? undefined : setInterval(update, 20000);
    return () => {
      clearTimeout(start);
      clearInterval(id);
      document.removeEventListener("visibilitychange", update);
      controller?.abort();
      controller = undefined;
    };
  }, [paused, tick, initial, params]);
  const rows = board?.items ?? [],
    now = board?.now ?? 0;
  return (
    <div className={css.desk}>
      <div className={css.heading}>
        <h1>
          <span>Ω</span> Omega Score
        </h1>
        <button onClick={() => pause(!paused)}>
          <Activity size={15} />
          {paused ? "Resume" : failed ? "Retrying" : "Live · 20s"}
        </button>
        <button aria-label="Refresh scores" onClick={() => reload(tick + 1)}>
          <RefreshCw size={15} />
          {istTime(now)} IST
        </button>
      </div>
      <p>
        Tracked buys in the last 24 hours · Select a token to inspect the
        evidence.
      </p>
      {failed && (
        <p role="alert" className={css.warn}>
          Refresh failed.{" "}
          {board
            ? "Showing the last successful reading."
            : "Scores unavailable."}
        </p>
      )}
      <div className={css.stats}>
        {[
          ["Observed", board?.observed, "Distinct tokens"],
          ["Scored", board?.scored, "Fresh price + coverage"],
          ["Multi-wallet", board?.multi, "2+ buyers in 30m"],
          ["Priority", board?.priority, "Passed all checks"],
          ["Risk flags", board?.flagged, "Includes blocked"],
        ].map(([label, n, hint]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{board ? n : "—"}</strong>
            <small>{hint}</small>
          </div>
        ))}
      </div>
      {board && (
        <div className={css.sources}>
          <strong>Usable inputs · {board.observed} tokens</strong>
          {board.sources.map(([name, count]) => (
            <span key={name}>
              {name}{" "}
              <b className={count === 0 ? css.warn : undefined}>{count}</b>
            </span>
          ))}
        </div>
      )}
      <details className={css.guide}>
        <summary>How Omega v1 works</summary>
        <p>
          Research ranking out of 100. Wallet demand contributes 20, Keel
          confidence 15, buyer quality 30, timing and liquidity 20, manual
          Deepnets reviews 10 and confirmed posts plus FOMO authors 5. Missing
          points stay missing. Price and market evidence expire after 20
          minutes. Positive reviews and social evidence expire after 24 hours.
        </p>
        <p>
          Priority requires 70+, two recent buyers, a complete fresh buyer
          reading, known liquidity and a fresh clean review with safe liquidity.
          Dangerous or unsafe reviews and liquidity below $5K cap the score at
          29. Other risk flags cap it at 59. A score is a review priority, never
          a probability or trade instruction.
        </p>
      </details>
      <div className={css.controls}>
        <label>
          <Search size={16} />
          <input
            placeholder="Symbol or mint"
            aria-label="Search tokens"
            value={search}
            onChange={(e) => {
              go(0);
              query(e.target.value);
            }}
          />
        </label>
        <select
          aria-label="Filter state"
          value={filter}
          onChange={(e) => {
            go(0);
            select(e.target.value);
          }}
        >
          {["All", "Priority", "Watch", "Risk", "Blocked", "Pending"].map(
            (s) => (
              <option key={s}>{s}</option>
            ),
          )}
        </select>
        <select
          aria-label="Sort descending"
          value={sort}
          onChange={(e) => {
            go(0);
            by(e.target.value);
          }}
        >
          {sorts.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <small>
          {loading ? "Updating…" : (board?.matched ?? 0) + " matches"}
        </small>
      </div>
      <div className={css.list}>
        <div className={css.row}>
          {[
            "Token",
            "Omega ↓",
            "Status",
            "Last MC",
            "Since seen",
            "Buyers · 24h",
            "Last buy",
            "",
          ].map((x) => (
            <small key={x}>
              {x === "Omega ↓" && sort !== "Omega Score" ? "Omega" : x}
            </small>
          ))}
        </div>
        {rows.map((t) => (
          <details key={t.mint}>
            <summary className={css.row}>
              <div className={css.token}>
                <Avatar label={t.symbol} src={t.image} size={36} />
                <div>
                  <strong>{t.symbol}</strong>
                  <small>{short(t.mint)}</small>
                </div>
              </div>
              <div>
                <b>{t.score ?? "—"}</b>
                <small>{t.coverage}% inputs</small>
              </div>
              <span data-state={t.state}>{t.state}</span>
              <div>
                {usd(t.mc)}
                <small>{ago(t.priceAt, now)} old</small>
              </div>
              <div>
                {xs(t.ratio)}
                <small>From {usd(t.first)}</small>
              </div>
              <div>
                {t.buyers}
                <small>{t.recent} in 30m</small>
              </div>
              <div>{ago(t.lastBuy, now)}</div>
              <ChevronDown size={15} />
            </summary>
            <Evidence item={t} now={now} />
          </details>
        ))}
        {!rows.length && board && <p>No tracked buys match this view.</p>}
      </div>
      {board && board.matched > 30 && (
        <div className={css.controls}>
          <button
            disabled={loading || board.page === 0}
            onClick={() => go(board.page - 1)}
          >
            Previous
          </button>
          <span>
            Page {board.page + 1} of {Math.ceil(board.matched / 30)}
          </span>
          <button
            disabled={loading || (board.page + 1) * 30 >= board.matched}
            onClick={() => go(board.page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
