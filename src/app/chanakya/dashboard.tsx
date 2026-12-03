"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

type Token = {
  mint: string; name: string | null; symbol: string | null; image_url: string | null;
  source: string; confidence: number; qualified_at: string; quote_at: string | null;
  entry_price: number | null; entry_mcap: number | null; last_price: number | null;
  last_mcap: number | null; gain: number | null; peak: number | null;
  drawdown: number | null; basis: string | null; observed_at: string | null;
};

type Dashboard = { total: number; matching: number; milestones: number[]; tokens: Token[]; leaders: Token[]; pageSize: number };
type Snapshot = { id: string; checked_at: string; stage: string; market: { priceUsd?: number; mcapUsd?: number; observedAt?: string; source?: string } };
type History = { snapshots: Snapshot[]; nextBefore: string | null };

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
const compact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });
const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 5 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const money = (n: number | null | undefined, format = compact) => n == null ? "—" : format.format(n);
const pct = (n: number | null) => n == null ? "—" : percent.format(n);
const multiple = (n: number | null) => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + "×";
const timestamp = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "—";
const tokenLabel = (token: Token) => token.symbol || token.name || token.mint.slice(0, 6);

async function load<T>(params: URLSearchParams, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/chanakya?" + params, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not load Chanakya data.");
  return response.json();
}

function Avatar({ token }: { token: Token }) {
  const [failed, setFailed] = useState(false);
  if (token.image_url?.startsWith("https://") && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="ck-avatar" src={token.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span className="ck-avatar ck-avatar-text" aria-hidden="true">{tokenLabel(token).slice(0, 2).toUpperCase()}</span>;
}

function HistoryPanel({ token }: { token: Token }) {
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    load<History>(new URLSearchParams({ mint: token.mint }), controller.signal)
      .then(setHistory).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token.mint]);

  async function more() {
    if (!history?.nextBefore || busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = await load<History>(new URLSearchParams({ mint: token.mint, before: history.nextBefore }));
      setHistory({ ...next, snapshots: [...history.snapshots, ...next.snapshots] });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="ck-history">
    <div className="ck-history-head">
      <div><strong>{tokenLabel(token)} snapshots</strong><p className="ck-mono">{token.mint}</p></div>
      <div><small>Locked entry · {token.source}</small><p>{money(token.entry_price, price)} / {money(token.entry_mcap)} MC · {timestamp(token.quote_at)}</p></div>
    </div>
    {error && <p role="alert">Snapshot history could not be loaded.</p>}
    {!history && !error && <p role="status">Loading snapshots…</p>}
    {history && (history.snapshots.length ? <div className="ck-samples">
      <table><thead><tr><th>Observed (IST)</th><th>Price</th><th>Market cap</th><th>Source</th></tr></thead>
        <tbody>{history.snapshots.map(sample => <tr key={sample.id}>
          <td>{timestamp(sample.market.observedAt ?? sample.checked_at)}</td><td>{money(sample.market.priceUsd, price)}</td>
          <td>{money(sample.market.mcapUsd)}</td><td>{sample.market.source || sample.stage}</td>
        </tr>)}</tbody></table>
    </div> : <p>No subsequent market snapshots available.</p>)}
    {history?.nextBefore && <button type="button" disabled={busy} onClick={more}>{busy ? "Loading…" : "Older snapshots"}</button>}
  </div>;
}

const mobileQuery = "(max-width: 760px)";
function subscribeToMobile(change: () => void) {
  const query = window.matchMedia(mobileQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

export default function Chanakya() {
  const isMobile = useSyncExternalStore(subscribeToMobile, () => window.matchMedia(mobileQuery).matches, () => false);
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState("");
  const [ranges, setRanges] = useState<Record<string, string>>({});
  const [level, setLevel] = useState(0);
  const [sort, setSort] = useState("gain");
  const [dir, setDir] = useState("desc");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Token | null>(null);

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
          <button className="ck-leader" type="button" key={token.mint} onClick={() => { setSelected(token); document.getElementById("ck-tracked")?.scrollIntoView({ block: "start" }); }}>
            <div className="ck-leader-top"><Avatar key={token.image_url} token={token} /><div><strong>{tokenLabel(token)}</strong><small>{token.confidence} confidence</small></div><span className="ck-rank">#{index + 1}</span></div>
            <strong className="ck-leader-gain">{pct(token.gain == null ? null : token.gain - 1)}</strong>
            <div className="ck-leader-bottom"><span>{money(token.entry_mcap)} entry MC</span><span>{multiple(token.peak)} peak</span></div>
          </button>,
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
              <button type="button" className="ck-mobile-token" aria-expanded={selected?.mint === token.mint}
                onClick={() => setSelected(selected?.mint === token.mint ? null : token)}>
                <Avatar key={token.image_url} token={token} />
                <span><strong>{tokenLabel(token)}</strong><small>{token.mint.slice(0, 5)}…{token.mint.slice(-4)}</small></span>
                <span className="ck-confidence">{token.confidence}</span>
              </button>
              <dl className="ck-mobile-metrics">
                <div><dt>Current gain</dt><dd className={token.gain == null ? "" : token.gain >= 1 ? "ck-up" : "ck-down"}>{pct(token.gain == null ? null : token.gain - 1)}</dd></div>
                <div><dt>Peak</dt><dd className="ck-peak">{multiple(token.peak)}</dd></div>
                <div><dt>Drawdown</dt><dd>{pct(token.drawdown)}</dd></div>
                <div><dt>Entry MC</dt><dd>{money(token.entry_mcap)}</dd></div>
                <div><dt>Latest MC</dt><dd>{money(token.last_mcap)}</dd></div>
                <div><dt>Latest price</dt><dd>{money(token.last_price, price)}</dd></div>
              </dl>
              {isMobile && selected?.mint === token.mint && <HistoryPanel token={token} key={token.mint} />}
            </li>)}</ul>
            {!data.tokens.length && <p className="ck-empty">No matching tokens.</p>}
          </div>
          <div className="ck-table-scroll" role="region" aria-label="Sortable token performance" tabIndex={0}>
            <table><thead><tr>{columns.map(([key, label]) => <th key={key} scope="col" aria-sort={sort === key ? dir === "asc" ? "ascending" : "descending" : "none"}>
              <button type="button" onClick={() => setOrder(key)}>{label} <span aria-hidden="true">{sort === key ? dir === "asc" ? "↑" : "↓" : "↕"}</span></button>
            </th>)}</tr></thead><tbody>
              {data.tokens.map(token => <tr key={token.mint}>
                <th scope="row"><button type="button" className="ck-token" aria-expanded={selected?.mint === token.mint} onClick={() => setSelected(selected?.mint === token.mint ? null : token)}><Avatar key={token.image_url} token={token} /><span><strong>{tokenLabel(token)}</strong><small>{token.mint.slice(0, 5)}…{token.mint.slice(-4)}</small></span></button></th>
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
          {selected && (!isMobile || !data?.tokens.some(token => token.mint === selected.mint)) && <HistoryPanel token={selected} key={selected.mint} />}
        </div>
        <p className="ck-foot">Latest stored quotes refresh on this page every 30 seconds. Quote times are shown in IST. Milestones count sampled peaks, and each token can qualify for multiple levels.</p>
      </section>
    </div>
  </div>;
}
