"use client";

import { useMemo, useState } from "react";
import type { LockTableRow } from "@/lib/conf80/locks-table";
import { SM_BUCKETS_ASKED, SM_BUCKETS_WIDE, bucketStats, type BucketStat } from "@/lib/conf80/locks-stats";
import { agoShort } from "@/lib/live/overlay";
import { useLive } from "@/components/use-live";
import { drawdownFrom } from "@/lib/tokens/view";
import { BASE_RATE_NOTE, EXIT_LABEL, trailPrice } from "@/lib/trade/plan";

type Row = LockTableRow & { drawdown: number | null; tradeTag: string; exitCount: number; sinceMin: number; tpLevel: number | null };
type Key = keyof Row;
type Col = { key: Key; label: string; title?: string; render: (r: Row, now: number) => React.ReactNode };

const ist = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }) : "—";
const usd = (n: number | null) => (n == null ? "—" : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(0)}`);
const pct = (n: number | null, sign = true) => (n == null ? "—" : `${sign && n >= 0 ? "+" : ""}${n.toFixed(n !== 0 && Math.abs(n) < 10 ? 1 : 0)}%`);
const sinceLock = (iso: string, now: number) => {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};
const tone = (n: number | null) => (n == null ? "" : n >= 0 ? "pos" : "neg");

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="k-link k-copy" title={text}
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }); }}>
      {done ? "copied" : `${text.slice(0, 4)}…${text.slice(-4)}`}
    </button>
  );
}

const COLS: Col[] = [
  { key: "symbol", label: "Token", render: (r) => <a className="k-link" href={`/tokens/${r.mint}`}>{r.symbol ?? r.mint.slice(0, 6)}</a> },
  { key: "tags", label: "Tags", title: "re-lock = locked before (first lock time/MC on hover; excluded from stats) · unverified = no top-10/insider data after the 10-min hold · pre-migration = still on the bonding curve · legacy <$11K = locked before the minimum · safety pending = no GMGN safety at lock",
    render: (r) => (r.tags.length ? r.tags.map((t) => <span key={t} className={`k-tag ${t === "re-lock" ? "" : "warn"}`} title={t === "re-lock" && r.firstLockedAt ? `first locked ${ist(r.firstLockedAt)} at ${usd(r.firstLockMcap)}` : undefined}>{t}</span>) : "—") },
  { key: "tradeTag", label: "Trade", title: `Label only, nothing is blocked. Tradeable = fresh launch (under 24h at lock) + entry MC under $50k + momentum 60+. Skip = not fresh with entry MC $50k+, or a revival. ${BASE_RATE_NOTE}`,
    render: (r) => (r.trade.tag === "tradeable" ? <span className="k-tag good" title={`${r.trade.reason}. ${BASE_RATE_NOTE}`}>Tradeable · entry {usd(r.lockMcap)}</span>
      : r.trade.tag === "skip" ? <span className="k-tag warn" title={r.trade.reason}>Skip · entry {usd(r.lockMcap)}</span> : "—") },
  { key: "tpLevel", label: "Exit levels", title: "Tradeable locks only: take half at 1.5x, stop at -40% from the lock, trail 30% off the post-lock peak once it has been above the lock.",
    render: (r) => {
      const lv = r.trade.levels;
      if (r.trade.tag !== "tradeable" || !lv) return "—";
      const tp = trailPrice(lv.entry, r.peakMcap);
      return <span>1.5x {usd(lv.takeHalf)} · stop {usd(lv.stop)} · trail {tp != null ? `${usd(tp)} (peak ${usd(r.peakMcap)})` : "30% off peak"}</span>;
    } },
  { key: "exitCount", label: "Exit alerts", title: "Each fires once per lock. In-app feed below, pushed to ntfy unless it was already true when first seen (catch-up).",
    render: (r) => (r.exitAlerts.length ? r.exitAlerts.map((a) => (
      <span key={a.kind} className={`k-tag ${a.kind === "stop" || a.kind === "trail" ? "warn" : a.kind === "take_half" ? "good" : ""}`}
        title={`${a.note ?? ""} ${ist(a.at)}${a.mode === "catchup" ? " (already true when first seen, not pushed)" : ""}`}>{EXIT_LABEL[a.kind]}{a.mode === "catchup" ? "*" : ""} {ist(a.at)}</span>
    )) : r.trade.tag === "tradeable" ? <span className="k-dim">none yet</span> : "—") },
  { key: "mint", label: "CA", render: (r) => <Copy text={r.mint} /> },
  { key: "lockedAt", label: "Locked (IST)", render: (r) => <span title={r.readyAt ? `ready ${ist(r.readyAt)}, crossed $11K ${ist(r.crossedAt)}` : undefined}>{ist(r.lockedAt)}{r.readyAt ? " ⏳" : ""}</span> },
  { key: "sinceMin", label: "Since lock", title: "Time since the lock. Tradeable exits are watched for 6h, with a marker at 3h.", render: (r, now) => <span className="k-dim">{sinceLock(r.lockedAt, now)}</span> },
  { key: "lockMcap", label: "Lock MC", render: (r) => usd(r.lockMcap) },
  { key: "curMcap", label: "MC now", title: "Live price x supply, refreshed every few minutes in the background and every ~30s while this page is open", render: (r) => usd(r.curMcap) },
  { key: "priceAt", label: "Price age", title: "How old the current price is", render: (r, now) => <span className="k-dim">{agoShort(r.priceAt ? new Date(r.priceAt).getTime() : null, now)}</span> },
  { key: "gainPct", label: "Gain now", render: (r) => <span className={tone(r.gainPct)}>{pct(r.gainPct)}</span> },
  { key: "peakGainPct", label: "Peak gain", render: (r) => <span className={tone(r.peakGainPct)} title={`peak ${ist(r.peakAt)}`}>{pct(r.peakGainPct)} <span className="k-dim">{ist(r.peakAt)}</span></span> },
  { key: "peakMcap", label: "Peak MC", title: "Highest candle high since the lock (GeckoTerminal 1-minute candles), not a sampled price", render: (r) => usd(r.peakMcap) },
  { key: "drawdown", label: "Drawdown", title: "Current MC below the peak MC", render: (r) => (r.drawdown == null ? "—" : r.drawdown < 0.05 ? "at peak" : <span className="neg">−{r.drawdown.toFixed(0)}%</span>) },
  { key: "smart", label: "Smart money", title: "GMGN smart-degen holders at lock (* = current value, not captured at lock)", render: (r) => (r.smart == null ? "—" : <b>{r.smart}{r.smSource === "now" ? "*" : ""}</b>) },
  { key: "keelSmart", label: "Keel SW", title: "Keel smart_wallets list entries that have seen this token", render: (r) => r.keelSmart },
  { key: "multiWallets", label: "Multi Intel", title: "Distinct tracked wallets that bought this token (sells ignored). Hover for names.", render: (r) => (r.multiWallets ? <span className="k-tag good multi" title={r.multiLabels.join(", ")}>Multi Intel ×{r.multiWallets}</span> : "—") },
  { key: "aPlusAtLock", label: "A+ at lock", title: "A+ as of the lock. 'later A+' = qualified only after the lock (not counted as an A+ lock).",
    render: (r) => (r.aPlusAtLock ? <span className="k-tag aplus" title={ist(r.aPlusAt)}>A+</span> : r.laterAPlus ? <span className="k-dim" title={ist(r.aPlusAt)}>later A+ {ist(r.aPlusAt)}</span> : "no") },
  { key: "lockConfidence", label: "Conf at lock", render: (r) => r.lockConfidence ?? "—" },
  { key: "top10", label: "Top-10", render: (r) => pct(r.top10, false) },
  { key: "insiders", label: "Insiders", title: "RugCheck insider wallets (count) · share of supply they hold. The veto is on the share (≥30%), not the count.",
    render: (r) => (r.insiders == null && r.insiderSupplyPct == null ? "—" : `${r.insiders ?? "—"}${r.insiderSupplyPct != null ? ` · ${r.insiderSupplyPct.toFixed(1)}%` : ""}`) },
  { key: "rugScore", label: "Rug score", render: (r) => r.rugScore ?? "—" },
  { key: "lpLocked", label: "LP locked", render: (r) => pct(r.lpLocked, false) },
  { key: "liq", label: "Liquidity", render: (r) => usd(r.liq) },
  { key: "chgH1", label: "1h at lock", render: (r) => <span className={tone(r.chgH1)}>{pct(r.chgH1)}</span> },
];

function cmp(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (Array.isArray(a) && Array.isArray(b)) return a.join(",").localeCompare(b.join(","));
  return String(a).localeCompare(String(b));
}

function Buckets({ title, stats }: { title: string; stats: BucketStat[] }) {
  const p = (n: number | null) => (n == null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(0)}%`);
  return (
    <table className="k-cap-table k-locks-buckets">
      <thead><tr><th>{title}</th>{stats.map((b) => <th key={b.label}>{b.label}</th>)}</tr></thead>
      <tbody>
        <tr><td>Locks</td>{stats.map((b) => <td key={b.label}>{b.n}</td>)}</tr>
        <tr><td>Median peak gain</td>{stats.map((b) => <td key={b.label}>{p(b.medianPeak)}</td>)}</tr>
        <tr><td>Avg peak gain</td>{stats.map((b) => <td key={b.label}>{p(b.avgPeak)}</td>)}</tr>
        <tr><td>Median gain now</td>{stats.map((b) => <td key={b.label}>{p(b.medianNow)}</td>)}</tr>
      </tbody>
    </table>
  );
}

/** Locks page body: server rows overlaid with /api/live every ~20s (prices, peaks from candle highs, price age). */
export function LocksLive({ rows }: { rows: LockTableRow[] }) {
  const live = useLive("locks", 20_000);
  const merged: Row[] = useMemo(() => rows.map((r) => {
    const l = live.rows.get(r.mint);
    const lk = l?.lk;
    const curMcap = l?.c ?? r.curMcap;
    const peakMcap = Math.max(lk?.pk ?? 0, r.peakMcap ?? 0, curMcap ?? 0) || null;
    const peakGainPct = lk?.pg != null ? Math.max(lk.pg, r.peakGainPct ?? -Infinity) : r.peakGainPct;
    return {
      ...r,
      curMcap,
      gainPct: lk?.g ?? r.gainPct,
      peakGainPct,
      peakAt: lk?.pt != null && (r.peakGainPct == null || (lk.pg ?? -Infinity) >= r.peakGainPct) ? new Date(lk.pt).toISOString() : r.peakAt,
      peakMcap,
      priceAt: l?.at != null ? new Date(l.at).toISOString() : r.priceAt,
      drawdown: drawdownFrom(curMcap, peakMcap),
      tradeTag: r.trade.tag,
      exitCount: r.exitAlerts.length,
      sinceMin: Math.max(0, Math.floor((live.now - new Date(r.lockedAt).getTime()) / 60_000)),
      tpLevel: r.trade.tag === "tradeable" ? r.trade.levels?.takeHalf ?? null : null,
    };
  }), [rows, live.rows, live.now]);
  const [multiMin, setMultiMin] = useState<number | null>(null);
  const shown = useMemo(() => (multiMin == null ? merged : merged.filter((r) => (r.multiWallets ?? 0) >= multiMin)), [merged, multiMin]);
  const multiCount = useMemo(() => merged.filter((r) => (r.multiWallets ?? 0) >= 2).length, [merged]);
  // Stats count each mint once: re-locks are shown in the table (tagged) but excluded from the buckets.
  const firsts = useMemo(() => merged.filter((r) => !r.relock), [merged]);
  const relocks = merged.length - firsts.length;
  const newest = merged.reduce((m, r) => Math.max(m, r.priceAt ? new Date(r.priceAt).getTime() : 0), 0) || null;
  return (
    <>
      <p className="k-dim k-live-line" aria-live="polite">
        Live · newest price {agoShort(newest, live.now)}{live.failed ? " · live refresh failed, showing last values" : ""}. Peak = highest 1-minute candle high since the lock. Buckets use {firsts.length} first locks; {relocks} re-lock{relocks === 1 ? "" : "s"} excluded.
      </p>
      <section className="k-locks-summary">
        <Buckets title="Smart money (first locks)" stats={bucketStats(firsts, SM_BUCKETS_ASKED)} />
        <Buckets title="Smart money (wider, first locks)" stats={bucketStats(firsts, SM_BUCKETS_WIDE)} />
      </section>
      <div className="k-frow k-multi-row" role="group" aria-label="Multi Intel filter">
        <button type="button" className={`k-chip k-multi ${multiMin != null ? "only" : ""}`} aria-pressed={multiMin != null} onClick={() => setMultiMin(multiMin != null ? null : 2)}
          title="Locks that 2+ of your tracked wallets bought (sells ignored)">
          🧠 Multi Intel only ({multiCount} lock{multiCount === 1 ? "" : "s"})
        </button>
        {[2, 3, 4].map((n) => (
          <button key={n} type="button" className={`k-chip ${multiMin === n ? "only" : ""}`} aria-pressed={multiMin === n} onClick={() => setMultiMin(multiMin === n ? null : n)}>
            {n}+ wallets
          </button>
        ))}
        {multiMin != null ? <span className="k-dim">Showing {shown.length} of {merged.length} locks</span> : null}
      </div>
      <LocksTable rows={shown} now={live.now} />
    </>
  );
}

function LocksTable({ rows, now }: { rows: Row[]; now: number }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "smart", dir: -1 });
  const sorted = useMemo(() => [...rows].sort((x, y) => {
    const c = cmp(x[sort.key], y[sort.key]);
    // nulls always last regardless of direction
    if (x[sort.key] == null || y[sort.key] == null) return c;
    return c * sort.dir;
  }), [rows, sort]);
  const click = (key: Key) => setSort((s) => (s.key === key ? { key, dir: (s.dir === 1 ? -1 : 1) as 1 | -1 } : { key, dir: -1 }));
  if (!rows.length) return <div className="k-empty">No Conf80 locks match.</div>;
  return (
    <div className="k-locks-wrap">
      <table className="k-cap-table k-locks-table">
        <thead>
          <tr>
            {COLS.map((c) => (
              <th key={c.key} title={c.title} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                <button type="button" className="k-th-btn" onClick={() => click(c.key)}>
                  {c.label}{sort.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.mint}>{COLS.map((c) => <td key={c.key}>{c.render(r, now)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
