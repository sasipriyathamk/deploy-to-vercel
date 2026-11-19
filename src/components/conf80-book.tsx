"use client";
import { useCallback, useEffect, useState } from "react";
import { Copy, Lock, RefreshCw } from "lucide-react";
import { compactUsd, fmtTime, signedPct } from "@/lib/format";
import type { Conf80Row, Conf80Summary } from "@/lib/conf80/book";

const tone = (n: number | null | undefined) => (n == null ? "neutral" : n > 0 ? "positive" : n < 0 ? "negative" : "neutral");
const gmgn = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;

export function Conf80Book() {
  const [data, setData] = useState<Conf80Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/conf80", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return (
    <div className="conf80-page">
      <div className="page-eyebrow"><span>Locked the first time confidence goes above 80 · entry never changes · no trade sizes</span></div>
      <div className="section-heading">
        <div><h1>Conf 80+</h1></div>
        <button className="outline-control" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>
      {error && <div className="notice error" role="alert">Couldn’t load Conf 80+ stats.{data ? " Showing the last received data." : ""}</div>}
      {!data ? (
        <div className="loading-state" role="status"><Lock size={25} /><h2>{error ? "Stats unavailable" : "Loading Conf 80+"}</h2></div>
      ) : (
        <Content d={data} />
      )}
    </div>
  );
}

function Content({ d }: { d: Conf80Summary }) {
  type K = keyof Conf80Row;
  const [sortKey, setSortKey] = useState<K | null>(null);
  const [asc, setAsc] = useState(false);
  const rows = sortKey == null ? d.rows : [...d.rows].sort((a, b) => {
    const x = a[sortKey], y = b[sortKey];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return asc ? c : -c;
  });
  const th = (label: string, k: K) => (
    <th style={{ cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === k) setAsc(!asc); else { setSortKey(k); setAsc(false); } }}>
      {label}{sortKey === k ? (asc ? " ▲" : " ▼") : ""}
    </th>
  );
  return (
    <>
      <div className="conf80-stats">
        <Stat label="Tokens locked" value={String(d.count)} />
        <Stat label="In profit" value={`${d.inProfit} (${d.inProfitPct.toFixed(0)}%)`} tone={d.inProfitPct} />
        {d.hits.map((h) => (
          <Stat key={h.label} label={`Hit ${h.label}`} value={`${h.count} (${h.pct.toFixed(0)}%)`} />
        ))}
        <Stat label="Gain now max / min / med" value={`${signedPct(d.now.max)} / ${signedPct(d.now.min)} / ${signedPct(d.now.median)}`} />
        <Stat label="Peak max / min / med" value={`${signedPct(d.peak.max)} / ${signedPct(d.peak.min)} / ${signedPct(d.peak.median)}`} />
      </div>
      <div className="conf80-table-wrap">
        <table className="conf80-table">
          <thead>
            <tr>
              {th("Token", "symbol")}
              {th("Locked at (IST)", "lockedAt")}
              {th("Entry conf", "entryConfidence")}
              {th("Now conf", "curConfidence")}
              {th("Entry MC", "entryMcapUsd")}
              {th("Now MC", "curMcapUsd")}
              {th("Peak MC", "peakMcapUsd")}
              {th("Gain now", "gainPct")}
              {th("Peak gain", "peakGainPct")}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={9}>No tokens have locked above 80 yet.</td></tr>
            ) : rows.map((row) => {
              const drop = row.curConfidence != null ? row.curConfidence - row.entryConfidence : null;
              return (
                <tr key={row.mint}>
                  <td className="conf80-token">
                    <a href={gmgn(row.mint)} target="_blank" rel="noreferrer">{row.symbol || row.mint.slice(0, 6)}</a>
                    <button type="button" className="conf80-copy" title="Copy mint" onClick={() => void navigator.clipboard.writeText(row.mint)}>
                      <Copy size={12} />
                    </button>
                  </td>
                  <td>{fmtTime(row.lockedAt)}</td>
                  <td>{row.entryConfidence}</td>
                  <td className={tone(drop)}>
                    {row.curConfidence ?? "—"}
                    {drop != null && drop !== 0 ? ` (${drop > 0 ? "+" : ""}${drop})` : ""}
                  </td>
                  <td>{compactUsd(row.entryMcapUsd)}</td>
                  <td>{compactUsd(row.curMcapUsd)}</td>
                  <td>{compactUsd(row.peakMcapUsd)}</td>
                  <td className={tone(row.gainPct)}>{signedPct(row.gainPct)}</td>
                  <td className={tone(row.peakGainPct)}>{signedPct(row.peakGainPct)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Stat({ label, value, tone: t }: { label: string; value: string; tone?: number | null }) {
  return (
    <div className="conf80-stat">
      <span>{label}</span>
      <b className={tone(t)}>{value}</b>
    </div>
  );
}
