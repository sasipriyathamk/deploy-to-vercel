"use client";

import { useMemo, useState } from "react";
import type { LockTableRow } from "@/lib/conf80/locks-table";

type Key = keyof LockTableRow;
type Col = { key: Key; label: string; title?: string; render: (r: LockTableRow) => React.ReactNode };

const ist = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }) : "—";
const usd = (n: number | null) => (n == null ? "—" : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(0)}`);
const pct = (n: number | null, sign = true) => (n == null ? "—" : `${sign && n >= 0 ? "+" : ""}${n.toFixed(n !== 0 && Math.abs(n) < 10 ? 1 : 0)}%`);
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
  { key: "mint", label: "CA", render: (r) => <Copy text={r.mint} /> },
  { key: "lockedAt", label: "Locked (IST)", render: (r) => <span title={r.readyAt ? `ready ${ist(r.readyAt)}, crossed $11K ${ist(r.crossedAt)}` : undefined}>{ist(r.lockedAt)}{r.readyAt ? " ⏳" : ""}</span> },
  { key: "lockMcap", label: "Lock MC", render: (r) => usd(r.lockMcap) },
  { key: "curMcap", label: "MC now", render: (r) => usd(r.curMcap) },
  { key: "gainPct", label: "Gain now", render: (r) => <span className={tone(r.gainPct)}>{pct(r.gainPct)}</span> },
  { key: "peakGainPct", label: "Peak gain", render: (r) => <span className={tone(r.peakGainPct)} title={`peak ${ist(r.peakAt)}`}>{pct(r.peakGainPct)} <span className="k-dim">{ist(r.peakAt)}</span></span> },
  { key: "smart", label: "Smart money", title: "GMGN smart-degen holders at lock (* = current value, not captured at lock)", render: (r) => (r.smart == null ? "—" : <b>{r.smart}{r.smSource === "now" ? "*" : ""}</b>) },
  { key: "keelSmart", label: "Keel SW", title: "Keel smart_wallets list entries that have seen this token", render: (r) => r.keelSmart },
  { key: "aPlusAt", label: "A+", render: (r) => (r.aPlus ? <span className="k-tag aplus" title={ist(r.aPlusAt)}>A+ {ist(r.aPlusAt)}</span> : "no") },
  { key: "lockConfidence", label: "Conf at lock", render: (r) => r.lockConfidence ?? "—" },
  { key: "top10", label: "Top-10", render: (r) => pct(r.top10, false) },
  { key: "insiders", label: "Insiders", render: (r) => r.insiders ?? "—" },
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
  return String(a).localeCompare(String(b));
}

export function LocksTable({ rows }: { rows: LockTableRow[] }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "smart", dir: -1 });
  const sorted = useMemo(() => [...rows].sort((x, y) => {
    const c = cmp(x[sort.key], y[sort.key]);
    // nulls always last regardless of direction
    if (x[sort.key] == null || y[sort.key] == null) return c;
    return c * sort.dir;
  }), [rows, sort]);
  const click = (key: Key) => setSort((s) => (s.key === key ? { key, dir: (s.dir === 1 ? -1 : 1) as 1 | -1 } : { key, dir: -1 }));
  if (!rows.length) return <div className="k-empty">No Conf80 locks yet.</div>;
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
            <tr key={r.mint}>{COLS.map((c) => <td key={c.key}>{c.render(r)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
