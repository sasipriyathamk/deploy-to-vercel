"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import type { ChanakyaToken as Token } from "@/lib/db/chanakya";
import { Avatar, TokenExternalLinks, load, money, multiple, pct, price, timestamp, tokenLabel } from "./token-view";

type Dashboard = { total: number; matching: number; milestones: number[]; tokens: Token[]; leaders: Token[]; pageSize: number };
const levels = [2, 3, 5, 10, 50];
const filterFields = [
  ["gain", "Current gain (%)"], ["peak", "Peak gain (×)"],
  ["drawdown", "Drawdown magnitude (%)"], ["marketCap", "Latest market cap (USD)"],
  ["entry", "Entry market cap (USD)"], ["confidence", "Entry confidence"],
];

const columns = [
  ["token", "Token"], ["confidence", "Confidence"], ["entry", "Entry MC"], ["entryPrice", "Entry price"], ["price", "Latest price"],
  ["marketCap", "Latest MC"], ["gain", "Current gain"], ["peak", "Peak gain"],
  ["drawdown", "Max drawdown"], ["time", "Qualified"],
];
export default function Chanakya() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState("");
  const [ranges, setRanges] = useState<Record<string, string>>({});
  const [level, setLevel] = useState(0);
  const [sort, setSort] = useState("gain");
  const [dir, setDir] = useState("desc");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: search, sort, dir, page: String(page), milestone: String(level), ...ranges });
    async function refresh() {
      try {
        const value = await load<Dashboard>(params, controller.signal);
        if (!controller.signal.aborted) { setData(value); setError(false); }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    const initial = window.setTimeout(refresh, 220);
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 30_000);
    return () => { controller.abort(); window.clearTimeout(initial); window.clearInterval(poll); };
  }, [search, level, sort, dir, page, ranges]);

  function setOrder(key: string) {
    setDir(key === sort ? dir === "asc" ? "desc" : "asc" : key === "token" ? "asc" : "desc");
    setSort(key);
    setPage(1);
  }

  return <div className="ck">
    <div className="ck-wrap">
      <header className="ck-header"><Link href="/" className="ck-brand"><span aria-hidden="true">◈</span> Keel</Link><Link href="/">← Back to Keel</Link></header>
      <section className="ck-hero">
        <span className="ck-threshold">● &nbsp; CONFIDENCE ≥ 90</span>
        <h1>Chanakya</h1>
        <p>High-confidence Solana tokens, tracked from their locked entry.</p>
      </section>
      <section className="ck-stats" aria-label="Observed peak milestones">
        <div className="ck-stat ck-stat-total"><span>Qualified tokens</span><strong>{data?.total ?? "—"}</strong></div>
        {levels.map((item, index) => <button type="button" key={item} className="ck-stat" aria-pressed={level === item} onClick={() => { setLevel(level === item ? 0 : item); setPage(1); }}>
          <span>Reached {item}×</span><strong>{data?.milestones[index] ?? "—"}</strong>
        </button>)}
      </section>
      <section className="ck-section">
        <div className="ck-section-title"><h2>Top performers</h2><span>Ranked by latest observed gain</span></div>
        {data?.leaders.length ? <div className="ck-leaders">{data.leaders.map((token, index) =>
          <Link className="ck-leader" key={token.mint} href={`/chanakya/${token.mint}`} prefetch={false}>
            <div className="ck-leader-top"><Avatar key={token.image_url} token={token} /><div><strong>{tokenLabel(token)}</strong><small>{token.confidence} confidence</small></div><span className="ck-rank">#{index + 1}</span></div>
            <strong className="ck-leader-gain">{pct(token.gain == null ? null : token.gain - 1)}</strong>
            <div className="ck-leader-bottom"><span>{money(token.entry_mcap)} entry MC</span><span>{multiple(token.peak)} peak</span></div>
          </Link>,
        )}</div> : <p className="ck-empty">{data ? "No positive current gains are available yet." : "Waiting for performance data."}</p>}
      </section>
      <section className="ck-section" id="ck-tracked">
        <div className="ck-section-title"><h2>Tracked tokens</h2><span>Observed peaks · quotes shown in USD</span></div>
        <div className="ck-panel">
          <div className="ck-tools">
            <input aria-label="Search tokens" placeholder="Search token or mint" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
            <label>Peak <select value={level} onChange={event => { setLevel(Number(event.target.value)); setPage(1); }}>
              <option value={0}>All gains</option>{levels.map(item => <option key={item} value={item}>{item}× and above</option>)}
            </select></label>
          </div>
          <details className="ck-filters">
            <summary>Range filters{Object.values(ranges).filter(Boolean).length ? " · Active" : ""}</summary>
            <div className="ck-filter-grid">{filterFields.map(([key, label]) => <fieldset key={key}>
              <legend>{label}</legend>
              {["Min", "Max"].map(bound => {
                const id = key + bound;
                return <label key={id}>{bound}<input type="number" step="any" value={ranges[id] ?? ""}
                  onChange={event => { setRanges({ ...ranges, [id]: event.target.value }); setPage(1); }} /></label>;
              })}
            </fieldset>)}</div>
            <button type="button" onClick={() => { setRanges({}); setLevel(0); setSearch(""); setPage(1); }}>Clear filters</button>
          </details>
          {error && <p className="ck-empty" role="alert">Could not refresh Chanakya. Retrying automatically.</p>}
          {!data && !error && <p className="ck-empty" role="status">Loading qualifying tokens…</p>}
          {data && <>
          <div className="ck-mobile-table">
            <div className="ck-mobile-sort">
              <label>Sort by <select value={sort} onChange={event => setOrder(event.target.value)}>
                {columns.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select></label>
              <button type="button" onClick={() => setOrder(sort)} aria-label={dir === "asc" ? "Sort descending" : "Sort ascending"}>{dir === "asc" ? "↑ Asc" : "↓ Desc"}</button>
            </div>
            <ul aria-label="Tracked tokens">{data.tokens.map(token => <li key={token.mint}>
              <div className="ck-token-actions">
              <Link className="ck-mobile-token" href={`/chanakya/${token.mint}`} prefetch={false}>
                <Avatar key={token.image_url} token={token} />
                <span><strong>{tokenLabel(token)}</strong><small>{token.mint.slice(0, 5)}…{token.mint.slice(-4)}</small></span>
                <span className="ck-confidence">{token.confidence}</span>
              </Link>
              <TokenExternalLinks token={token} />
              </div>
              <dl className="ck-mobile-metrics">
                <div><dt>Current gain</dt><dd className={token.gain == null ? "" : token.gain >= 1 ? "ck-up" : "ck-down"}>{pct(token.gain == null ? null : token.gain - 1)}</dd></div>
                <div><dt>Peak</dt><dd className="ck-peak">{multiple(token.peak)}</dd></div>
                <div><dt>Drawdown</dt><dd>{pct(token.drawdown)}</dd></div>
                <div><dt>Entry MC</dt><dd>{money(token.entry_mcap)}</dd></div>
                <div><dt>Latest MC</dt><dd>{money(token.last_mcap)}</dd></div>
                <div><dt>Latest price</dt><dd>{money(token.last_price, price)}</dd></div>
              </dl>
            </li>)}</ul>
            {!data.tokens.length && <p className="ck-empty">No matching tokens.</p>}
          </div>
          <div className="ck-table-scroll" role="region" aria-label="Sortable token performance" tabIndex={0}>
            <table><thead><tr>{columns.map(([key, label]) => <th key={key} scope="col" aria-sort={sort === key ? dir === "asc" ? "ascending" : "descending" : "none"}>
              <button type="button" onClick={() => setOrder(key)}>{label} <span aria-hidden="true">{sort === key ? dir === "asc" ? "↑" : "↓" : "↕"}</span></button>
            </th>)}</tr></thead><tbody>
              {data.tokens.map(token => <tr key={token.mint}>
                <th scope="row"><div className="ck-token-actions"><Link className="ck-token" href={`/chanakya/${token.mint}`} prefetch={false}><Avatar key={token.image_url} token={token} /><span><strong>{tokenLabel(token)}</strong><small>{token.mint.slice(0, 5)}…{token.mint.slice(-4)}</small></span></Link><TokenExternalLinks token={token} /></div></th>
                <td><span className="ck-confidence">{token.confidence}</span></td><td>{money(token.entry_mcap)}</td><td>{money(token.entry_price, price)}</td>
                <td>{money(token.last_price, price)}<small>{timestamp(token.observed_at)}</small></td><td>{money(token.last_mcap)}</td>
                <td className={token.gain == null || token.gain === 1 ? "" : token.gain > 1 ? "ck-up" : "ck-down"}>{pct(token.gain == null ? null : token.gain - 1)}<small>{token.basis ?? ""}</small></td>
                <td className="ck-peak">{multiple(token.peak)}</td><td className={token.drawdown === 0 ? "" : "ck-down"}>{pct(token.drawdown)}</td>
                <td>{timestamp(token.qualified_at)}<small>{token.source}</small></td>
              </tr>)}
              {!data.tokens.length && <tr><td colSpan={columns.length} className="ck-empty">No matching tokens.</td></tr>}
            </tbody></table>
          </div>
          <div className="ck-page"><span>{data.matching.toLocaleString()} matching · page {page}</span><div>
            <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
            <button type="button" disabled={page * data.pageSize >= data.matching} onClick={() => setPage(page + 1)}>Next</button>
          </div></div></>}
        </div>
        <p className="ck-foot">Latest stored quotes refresh on this page every 30 seconds. Quote times are shown in IST. Milestones count sampled peaks, and each token can qualify for multiple levels.</p>
      </section>
    </div>
  </div>;
}
