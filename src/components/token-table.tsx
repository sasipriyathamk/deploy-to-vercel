"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { ConfidenceBadge, TokenConfidence } from "@/components/token-confidence";
import { TokenReturn } from "@/components/token-return";
import { useLive } from "@/components/use-live";
import { compactUsd, shortAddress, signedPct } from "@/lib/format";
import { overlayRows } from "@/lib/live/overlay";
import type { TokenTable as TableData } from "@/lib/tokens/table";
import { fmtMinutes, sortRows, type SortKey } from "@/lib/tokens/view";

const PAGE_SIZE = 25;
const views = [
  ["all", "All tokens"], ["locked", "Conf80 locks"], ["high", "Logged above 85"],
] as const;
const sorts = [
  ["confidence", "Current confidence"], ["mcap", "Market cap"],
  ["lockGain", "Gain since lock"], ["lockPeak", "Peak since lock"],
] as const satisfies readonly (readonly [SortKey, string])[];
type View = typeof views[number][0];

export function TokenTable() {
  const [data, setData] = useState<TableData | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("locked");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"recent" | SortKey>("recent");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [limit, setLimit] = useState(PAGE_SIZE);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/tokens", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setData(await response.json());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [reload]);

  const live = useLive("board", 30_000);
  const all = useMemo(() => {
    const rows = overlayRows(data?.rows ?? [], live.rows);
    return [...new Map(rows.map((row) => [row.mint, row])).values()];
  }, [data, live.rows]);
  const counts = useMemo(() => ({
    all: all.length,
    locked: all.filter((row) => row.lock).length,
    high: all.filter((row) => row.confidenceEntry).length,
  }), [all]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = all.filter((row) => {
      if ((view === "locked" && !row.lock) || (view === "high" && !row.confidenceEntry)) return false;
      return !q || [row.symbol, row.name, row.mint, row.confidenceEntry?.symbol, row.confidenceEntry?.name]
        .some((value) => value?.toLowerCase().includes(q));
    });
    if (sort !== "recent") return sortRows(filtered, sort, direction);
    const date = (row: typeof filtered[number]) => {
      const at = view === "high" ? row.confidenceEntry?.at : view === "locked" ? row.lock?.lockedAt : row.createdAt;
      return at ? Date.parse(at) || 0 : 0;
    };
    return filtered.sort((a, b) => (date(b) - date(a)) * (direction === "desc" ? 1 : -1) || a.mint.localeCompare(b.mint));
  }, [all, direction, query, sort, view]);
  const overview = data?.lockOverview;

  return (
    <div className="k-page k-token-workspace">
      <header className="k-head">
        <div><div className="k-brand">Keel</div><h1>Tokens</h1></div>
        <AppNav current="tokens"><Link className="k-confidence-open" href="/tokens/confidence">Confidence Explorer</Link></AppNav>
      </header>

      {overview && <section className="k-token-stats" aria-label="First-lock performance">
        <h2>First-lock performance</h2>
        <dl>
          <div><dt>2× win rate</dt><dd>{overview.resolved ? `${overview.inProfitPct.toFixed(1)}%` : "—"}</dd><small>{overview.inProfit}/{overview.resolved} resolved</small></div>
          <div><dt>Reached 2×</dt><dd>{overview.total ? `${overview.hit2xPct.toFixed(1)}%` : "—"}</dd><small>{overview.hit2x}/{overview.total} first locks</small></div>
          <div><dt>Median peak</dt><dd>{signedPct(overview.medianPeakPct)}</dd></div>
          <div><dt>Median time to peak</dt><dd>{fmtMinutes(overview.medianTimeToPeakMinutes)}</dd></div>
        </dl>
      </section>}

      <div className="k-token-tabs" role="group" aria-label="Token view">
        {views.map(([id, label]) => (
          <button type="button" className="k-btn" key={id} aria-pressed={view === id}
            onClick={() => { setView(id); setLimit(PAGE_SIZE); }}>
            {label} {data ? counts[id] : ""}
          </button>
        ))}
      </div>
      <div className="k-token-tools">
        <input className="k-btn" type="search" aria-label="Find a token" placeholder="Search token or address" value={query}
          onChange={(event) => { setQuery(event.target.value); setLimit(PAGE_SIZE); }} />
        <select className="k-btn" aria-label="Sort tokens" value={sort}
          onChange={(event) => { setSort(event.target.value as typeof sort); setLimit(PAGE_SIZE); }}>
          <option value="recent">{view === "high" ? "Recently logged" : view === "locked" ? "Recently locked" : "Recently created"}</option>
          {sorts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button type="button" className="k-btn" aria-label={direction === "desc" ? "Sort ascending" : "Sort descending"}
          onClick={() => { setDirection(direction === "desc" ? "asc" : "desc"); setLimit(PAGE_SIZE); }}>
          {direction === "desc" ? "↓" : "↑"}
        </button>
        <button type="button" className="k-btn" disabled={loading} onClick={() => void reload()}>Refresh</button>
      </div>
      {error && <p role="alert" className="k-note">{data ? "Refresh failed. Showing the last data received." : "Couldn’t load tokens. Try refreshing."}</p>}
      {live.failed && data && <p className="k-dim">Live prices unavailable. Showing the last received prices.</p>}
      {!data && loading && <p role="status">Loading tokens…</p>}
      {data && rows.length === 0 && <p>No matching tokens.</p>}
      <ul className="k-token-results">
        {rows.slice(0, limit).map((row) => (
          <li key={row.mint}>
            <div className="k-token-result-top">
              <Link href={`/tokens/${row.mint}`}>{row.symbol ?? row.name ?? shortAddress(row.mint)}</Link>
              <small>{shortAddress(row.mint)}</small>
            </div>
            {view === "high" ? <TokenConfidence row={row} /> : <div className="k-token-result-metrics">
              <div><small>Confidence</small><br /><ConfidenceBadge value={row.confidence} /></div>
              <span>Market cap <b>{compactUsd(row.mcapUsd)}</b></span>
            </div>}
            {row.lock && <div className="k-token-result-metrics">
              <span>Since lock <b><TokenReturn value={row.lock.gainPct} baseline="Conf80 lock" /></b></span>
              <span>Peak since lock <b><TokenReturn value={row.lock.peakGainPct} baseline="Conf80 lock" peak /></b></span>
            </div>}
          </li>
        ))}
      </ul>
      {rows.length > limit && <button type="button" className="k-btn" onClick={() => setLimit(limit + PAGE_SIZE)}>
        Show more ({limit}/{rows.length})
      </button>}
    </div>
  );
}
