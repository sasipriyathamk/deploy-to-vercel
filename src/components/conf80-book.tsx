"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { compactUsd, fmtAge, fmtTime, shortAddress, signedPct } from "@/lib/format";
import type { Conf80Row, Conf80Summary } from "@/lib/conf80/book";
import { tagsFor } from "@/lib/gmgn/scores";

const PAGE = 30;
const REFRESH_MS = 120_000;
const tone = (n: number | null | undefined) => (n == null ? "" : n > 0 ? "pos" : n < 0 ? "neg" : "");
const scoreTone = (n: number | null) => (n == null ? "" : n >= 65 ? "pos" : n < 40 ? "neg" : "mid");
const gmgnUrl = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;
const dexUrl = (mint: string) => `https://dexscreener.com/solana/${mint}`;

type SortKey = "peak" | "latest" | "gain" | "entryMc" | "safety" | "flow";
const SORTS: { key: SortKey; label: string; get: (r: Conf80Row) => number | null }[] = [
  { key: "peak", label: "Peak gain", get: (r) => r.peakGainPct },
  { key: "latest", label: "Latest lock", get: (r) => (r.lockedAt ? Date.parse(r.lockedAt) : null) },
  { key: "gain", label: "Gain now", get: (r) => r.gainPct },
  { key: "entryMc", label: "Lock MC", get: (r) => r.entryMcapUsd },
  { key: "safety", label: "Safety", get: (r) => r.entrySafety ?? r.safety },
  { key: "flow", label: "Flow", get: (r) => r.entryFlow ?? r.flow },
];
type Band = "all" | "early" | "late";

export function Conf80Book() {
  const [data, setData] = useState<Conf80Summary | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [at, setAt] = useState<number | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/conf80", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
      setAt(Date.now());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);
  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand">Keel</div>
          <h1>Conf 80+ locks</h1>
          <p className="k-sub">Locked the first time confidence goes above 80. Entry never changes. Sub-scores are shadow-only.</p>
        </div>
        <button className="k-btn" disabled={loading} onClick={() => void load()} aria-label="Refresh">
          <RefreshCw size={15} className={loading ? "k-spin" : ""} />
          <span>{at ? fmtTime(new Date(at)).split(", ")[1] : "Refresh"}</span>
        </button>
      </header>
      {error && <div className="k-note" role="alert">Couldn’t load the lock stats.{data ? " Showing the last data received." : ""}</div>}
      {data ? <Content d={data} /> : <div className="k-empty">{error ? "Stats unavailable" : "Loading…"}</div>}
    </div>
  );
}

function Content({ d }: { d: Conf80Summary }) {
  const [sort, setSort] = useState<SortKey>("peak");
  const [band, setBand] = useState<Band>("all");
  const [shown, setShown] = useState(PAGE);
  const rows = useMemo(() => {
    const get = SORTS.find((s) => s.key === sort)!.get;
    return d.rows
      .filter((r) => band === "all" || (band === "late" ? r.late : !r.late))
      .sort((a, b) => {
        const x = get(a), y = get(b);
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        return y - x;
      });
  }, [d.rows, sort, band]);
  const page = rows.slice(0, shown);
  return (
    <>
      <section className="k-stats">
        <Stat label="Locked" value={String(d.count)} />
        <Stat label="In profit now" value={`${d.inProfit} · ${d.inProfitPct.toFixed(0)}%`} />
        {d.hits.map((h) => <Stat key={h.label} label={`Hit ${h.label}`} value={`${h.count} · ${h.pct.toFixed(0)}%`} />)}
        <Stat label="Median now / peak" value={`${signedPct(d.now.median)} / ${signedPct(d.peak.median)}`} />
        {d.bands.map((b) => (
          <Stat key={b.label} label={b.label} value={`${b.count} · 2x ${b.hit2x} · med ${signedPct(b.medianPeak)}`} />
        ))}
      </section>
      <section className="k-controls">
        <div className="k-seg" role="group" aria-label="Band">
          {(["all", "early", "late"] as Band[]).map((b) => (
            <button key={b} aria-pressed={band === b} onClick={() => { setBand(b); setShown(PAGE); }}>
              {b === "all" ? "All" : b === "early" ? "Early <$200k" : "Late ≥$200k"}
            </button>
          ))}
        </div>
        <label className="k-sort">
          Sort
          <select value={sort} onChange={(e) => { setSort(e.target.value as SortKey); setShown(PAGE); }}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      </section>
      {rows.length === 0 ? (
        <div className="k-empty">No locks in this view yet.</div>
      ) : (
        <>
          <div className="k-table-wrap">
            <table className="k-table">
              <thead>
                <tr>
                  <th>Token</th><th>Locked (IST)</th><th>Lock price / MC</th><th>Conf lock → now</th>
                  <th>Safety · Mom · Flow</th><th>Now MC</th><th>Gain now</th><th>Peak</th><th>Launchpad · Age</th>
                </tr>
              </thead>
              <tbody>
                {page.map((r) => (
                  <tr key={r.mint}>
                    <td><TokenCell r={r} /><Tags r={r} /></td>
                    <td>{fmtTime(r.lockedAt)}</td>
                    <td>{compactUsd(r.entryPriceUsd)}<div className="k-dim">{compactUsd(r.entryMcapUsd)}</div></td>
                    <td><Conf r={r} /></td>
                    <td><Scores r={r} /></td>
                    <td>{compactUsd(r.curMcapUsd)}<div className="k-dim">peak {compactUsd(r.peakMcapUsd)}</div></td>
                    <td className={tone(r.gainPct)}>{signedPct(r.gainPct)}</td>
                    <td className={tone(r.peakGainPct)}>{signedPct(r.peakGainPct)}</td>
                    <td>{r.launchpad ?? "—"}<div className="k-dim">{r.venue ?? ""}{r.venue ? " · " : ""}{fmtAge(r.createdAt)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="k-cards">
            {page.map((r) => (
              <li key={r.mint} className="k-card">
                <div className="k-card-top">
                  <TokenCell r={r} />
                  <div className="k-card-gain">
                    <b className={tone(r.peakGainPct)}>{signedPct(r.peakGainPct)}</b>
                    <span className={tone(r.gainPct)}>now {signedPct(r.gainPct)}</span>
                  </div>
                </div>
                <Tags r={r} />
                <dl className="k-grid">
                  <div><dt>Locked</dt><dd>{fmtTime(r.lockedAt)}</dd></div>
                  <div><dt>Lock price · MC</dt><dd>{compactUsd(r.entryPriceUsd)} · {compactUsd(r.entryMcapUsd)}</dd></div>
                  <div><dt>Conf lock → now</dt><dd><Conf r={r} /></dd></div>
                  <div><dt>Now · peak MC</dt><dd>{compactUsd(r.curMcapUsd)} · {compactUsd(r.peakMcapUsd)}</dd></div>
                  <div><dt>Safety · Mom · Flow</dt><dd><Scores r={r} /></dd></div>
                  <div><dt>Launchpad · age</dt><dd>{r.launchpad ?? "—"}{r.venue ? ` · ${r.venue}` : ""} · {fmtAge(r.createdAt)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
          {shown < rows.length && (
            <button className="k-more" onClick={() => setShown(shown + PAGE)}>Show more ({rows.length - shown} left)</button>
          )}
        </>
      )}
    </>
  );
}

function TokenCell({ r }: { r: Conf80Row }) {
  return (
    <div className="k-token">
      {r.imageUrl ? <img src={r.imageUrl} alt="" width={28} height={28} loading="lazy" /> : <span className="k-ph" />}
      <div>
        <div className="k-sym">
          <b>{r.symbol || shortAddress(r.mint)}</b>
          {r.name && r.name !== r.symbol && <span className="k-name">{r.name}</span>}
        </div>
        <div className="k-links">
          <span className="k-mono">{shortAddress(r.mint)}</span>
          <button type="button" className="k-copy" title="Copy mint" aria-label="Copy mint" onClick={() => void navigator.clipboard.writeText(r.mint)}>
            <Copy size={12} />
          </button>
          <a href={gmgnUrl(r.mint)} target="_blank" rel="noreferrer">GMGN</a>
          <a href={dexUrl(r.mint)} target="_blank" rel="noreferrer">Dex</a>
        </div>
      </div>
    </div>
  );
}

function Conf({ r }: { r: Conf80Row }) {
  const drop = r.curConfidence != null ? r.curConfidence - r.entryConfidence : null;
  return (
    <span>
      {r.entryConfidence} → <span className={tone(drop)}>{r.curConfidence ?? "—"}</span>
      {r.minConfidence != null && <span className="k-dim"> (min {r.minConfidence})</span>}
    </span>
  );
}

function Scores({ r }: { r: Conf80Row }) {
  const lock = r.entrySafety != null;
  const vals = lock ? [r.entrySafety, r.entryMomentum, r.entryFlow] : [r.safety, r.momentum, r.flow];
  if (vals.every((v) => v == null)) return <span className="k-dim">no GMGN data</span>;
  return (
    <span className="k-scores" title={lock ? `At lock. Now: ${r.safety ?? "—"} · ${r.momentum ?? "—"} · ${r.flow ?? "—"}` : "Latest GMGN snapshot (none at lock)"}>
      {vals.map((v, i) => <b key={i} className={`k-score ${scoreTone(v ?? null)}`}>{v ?? "—"}</b>)}
      <span className="k-dim">{lock ? "lock" : "now"}</span>
    </span>
  );
}

function Tags({ r }: { r: Conf80Row }) {
  const tags = tagsFor(r.metrics, r.late);
  if (!tags.length) return null;
  return <div className="k-tags">{tags.map((t) => <span key={t.label} className={`k-tag ${t.tone}`}>{t.label}</span>)}</div>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="k-stat"><span>{label}</span><b>{value}</b></div>;
}
