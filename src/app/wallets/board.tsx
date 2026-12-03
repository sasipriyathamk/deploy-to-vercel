"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, ExternalLink, Pencil, RefreshCw } from "lucide-react";
import { AppNav } from "@/components/app-nav";
import { TrackedWallets } from "./tracked";
import type { WalletRow } from "@/lib/gmgn/wallet-scan";

type Period = "7d" | "30d";
type SortKey = "wr7" | "wr30" | "profit7" | "profit30" | "tokens" | "hold" | "updatedAt" | "name";
type Data = { wallets: WalletRow[]; total: number; withStats: number; lastScan: { at?: string } | null };

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const usd = (v: number | null) => {
  if (v == null) return "—";
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : a.toFixed(0);
  return `${v < 0 ? "−" : "+"}$${s}`;
};
const hold = (sec: number | null) => {
  if (sec == null) return "—";
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 86400).toFixed(1)}d`;
};
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const tone = (v: number | null, good = 0.5, ok = 0.4) => (v == null ? "" : v >= good ? "pos" : v >= ok ? "mid" : "neg");
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const gmgn = (a: string) => `https://gmgn.ai/sol/address/${a}`;
const labelsOf = (w: WalletRow) => (w.labels?.length ? w.labels : [w.source]);
const LABEL_TITLE = { smart: "GMGN smart money (smart_degen)", kol: "GMGN KOL (renowned)", bc: "GMGN blue-chip owner (bluechip_owner)" } as const;

export function WalletBoard({ showTrackedWallets = true }: { showTrackedWallets?: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [period, setPeriod] = useState<Period>("30d");
  const [minWr, setMinWr] = useState(0);
  const [minTokens, setMinTokens] = useState(20);
  const [profitable, setProfitable] = useState(false);
  const [kind, setKind] = useState<"all" | "smart" | "kol" | "bc">("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "wr30", dir: -1 });
  const [copied, setCopied] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/wallets", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn’t load wallets.");
      setData(body);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t load wallets.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const choosePeriod = (p: Period) => {
    setPeriod(p);
    setSort((s) => (s.key === "wr7" || s.key === "wr30" ? { key: p === "7d" ? "wr7" : "wr30", dir: s.dir } : s));
  };

  const rows = useMemo(() => {
    const list = (data?.wallets ?? []).filter((w) => {
      const wr = period === "7d" ? w.wr7 : w.wr30;
      const tk = period === "7d" ? w.tokens7 : w.tokens30;
      const pr = period === "7d" ? w.profit7 : w.profit30;
      if (wr == null) return false;
      if (wr < minWr / 100) return false;
      if ((tk ?? 0) < minTokens) return false;
      if (profitable && !((pr ?? 0) > 0)) return false;
      if (kind !== "all" && !labelsOf(w).includes(kind)) return false;
      return true;
    });
    const val = (w: WalletRow): number | string | null => {
      switch (sort.key) {
        case "tokens": return period === "7d" ? w.tokens7 : w.tokens30;
        case "hold": return period === "7d" ? w.hold7 : w.hold30;
        case "updatedAt": return w.updatedAt ? new Date(w.updatedAt).getTime() : null;
        case "name": return (w.name ?? w.twitter ?? "~").toLowerCase();
        default: return w[sort.key];
      }
    };
    return [...list].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [data, period, minWr, minTokens, profitable, kind, sort]);

  const copy = (a: string) => {
    void navigator.clipboard?.writeText(a);
    setCopied(a);
    setTimeout(() => setCopied(null), 1200);
  };

  const startRename = (w: WalletRow) => {
    setEditing(w.address);
    setEditName(w.name ?? "");
    setEditError(null);
  };

  const saveRename = async (address: string) => {
    const name = editName.trim();
    if (!name) { setEditError("Name this wallet."); return; }
    setEditBusy(true);
    setEditError(null);
    try {
      const res = await fetch("/api/wallets", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, name }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Couldn’t save the name.");
      setData((d) => d ? { ...d, wallets: d.wallets.map((w) => w.address === address ? { ...w, name } : w) } : d);
      setEditing(null);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : "Couldn’t save the name.");
    } finally {
      setEditBusy(false);
    }
  };

  const Th = ({ k, label }: { k: SortKey; label: string }) => (
    <th>
      <button className="k-th-btn" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : -1 }))}>
        {label}
        {sort.key === k && (sort.dir === -1 ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
      </button>
    </th>
  );

  const Who = ({ w }: { w: WalletRow }) => (
    <div>
      <div className="k-sym">
        <b>{w.name ?? (w.twitter ? `@${w.twitter}` : "Unnamed")}</b>
        {(["smart", "kol", "bc"] as const).filter((l) => labelsOf(w).includes(l)).map((l) => (
          <span key={l} className={`k-tag k-lab-${l}`} title={LABEL_TITLE[l]}>{l === "smart" ? "SM" : l === "kol" ? "KOL" : "BC"}</span>
        ))}
        <button type="button" className="k-copy" onClick={() => startRename(w)} aria-label={`Edit name for ${w.name ?? short(w.address)}`}>
          <Pencil size={12} />
        </button>
      </div>
      {editing === w.address && (
        <form className="k-rename" onSubmit={(e) => { e.preventDefault(); void saveRename(w.address); }}>
          <label className="k-search k-track-lab">
            <span className="sr-only">Wallet name</span>
            <input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Name"
              aria-label="Wallet name"
              autoFocus
            />
          </label>
          <button className="k-btn" type="submit" disabled={editBusy || !editName.trim()}>{editBusy ? "Saving…" : "Save"}</button>
          <button className="k-btn k-icon" type="button" onClick={() => setEditing(null)}>Cancel</button>
          {editError && <div className="k-note" role="alert">{editError}</div>}
        </form>
      )}
      <div className="k-links">
        <span className="k-mono">{short(w.address)}</span>
        <button className="k-copy" onClick={() => copy(w.address)} aria-label="Copy address">
          {copied === w.address ? <span className="pos">✓</span> : <Copy size={12} />}
        </button>
        <a href={gmgn(w.address)} target="_blank" rel="noreferrer">GMGN <ExternalLink size={10} /></a>
        {w.twitter && <a href={`https://x.com/${w.twitter}`} target="_blank" rel="noreferrer">@{w.twitter}</a>}
      </div>
      {w.tags.length > 0 && <div className="k-tags">{w.tags.slice(0, 4).map((t) => <span key={t} className="k-tag">{t.replace(/_/g, " ")}</span>)}</div>}
    </div>
  );

  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><a href="/">Keel</a> · Wallets</div>
          <h1>Wallets</h1>
          <p className="k-sub">
            Track source wallets Keel polls for new buys, and browse smart money (SM), KOL and blue-chip owner (BC) wallets seen on tokens.
            {data && <> {data.total} wallets, {data.withStats} with stats{data.lastScan?.at ? `, last scan ${ago(data.lastScan.at)}` : ""}.</>}
          </p>
        </div>
        <AppNav current="wallets">
          <button className="k-btn" disabled={loading} onClick={() => void load()} aria-label="Refresh">
            <RefreshCw size={14} className={loading ? "k-spin" : ""} />
          </button>
        </AppNav>
      </header>
      {error && <div className="k-note" role="alert">{error}</div>}

      {showTrackedWallets && <TrackedWallets />}

      <h2 className="k-track-lead">Smart wallet leaderboard</h2>
      <p className="k-dim k-track-lead-sub">GMGN 7D and 30D stats for wallets seen on Keel tokens. Scanned hourly.{data && <> {data.total} wallets, {data.withStats} with stats{data.lastScan?.at ? `, last scan ${ago(data.lastScan.at)}` : ""}.</>}</p>

      <div className="k-controls k-wfilters">
        <div className="k-seg" role="group" aria-label="Period">
          {(["7d", "30d"] as Period[]).map((p) => (
            <button key={p} aria-pressed={period === p} onClick={() => choosePeriod(p)}>{p.toUpperCase()}</button>
          ))}
        </div>
        <div className="k-seg" role="group" aria-label="Minimum win rate">
          {[0, 40, 50, 60].map((v) => (
            <button key={v} aria-pressed={minWr === v} onClick={() => setMinWr(v)}>{v === 0 ? "Any WR" : `≥${v}%`}</button>
          ))}
        </div>
        <div className="k-seg" role="group" aria-label="Type">
          {(["all", "smart", "kol", "bc"] as const).map((v) => (
            <button key={v} aria-pressed={kind === v} onClick={() => setKind(v)}>{v === "all" ? "All" : v === "smart" ? "Smart" : v === "kol" ? "KOL" : "BC"}</button>
          ))}
        </div>
        <label className="k-sort">
          Min tokens
          <select value={minTokens} onChange={(e) => setMinTokens(Number(e.target.value))}>
            {[0, 10, 20, 50, 100, 200].map((v) => <option key={v} value={v}>≥{v}</option>)}
          </select>
        </label>
        <label className="k-sort">
          <input type="checkbox" checked={profitable} onChange={(e) => setProfitable(e.target.checked)} /> Profit &gt; 0
        </label>
        <label className="k-sort k-only-m">
          Sort
          <select value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [k, d] = e.target.value.split(":"); setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 }); }}>
            <option value="wr30:-1">30D win rate</option>
            <option value="wr7:-1">7D win rate</option>
            <option value="profit30:-1">30D profit</option>
            <option value="profit7:-1">7D profit</option>
            <option value="tokens:-1">Tokens traded</option>
            <option value="hold:1">Shortest hold</option>
            <option value="updatedAt:-1">Recently updated</option>
          </select>
        </label>
      </div>
      <div className="k-dim" style={{ marginBottom: 8 }}>{rows.length} wallets match. Token count, hold and profit filter use the {period.toUpperCase()} window.</div>

      <div className="k-table-wrap">
        <table className="k-table">
          <thead>
            <tr>
              <Th k="name" label="Wallet" />
              <Th k="wr7" label="7D WR" />
              <Th k="wr30" label="30D WR" />
              <Th k="profit7" label="7D profit" />
              <Th k="profit30" label="30D profit" />
              <Th k="tokens" label={`Tokens ${period.toUpperCase()}`} />
              <Th k="hold" label="Avg hold" />
              <Th k="updatedAt" label="Updated" />
            </tr>
          </thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.address}>
                <td><Who w={w} /></td>
                <td className={tone(w.wr7)}><b>{pct(w.wr7)}</b></td>
                <td className={tone(w.wr30)}><b>{pct(w.wr30)}</b></td>
                <td className={w.profit7 == null ? "" : w.profit7 >= 0 ? "pos" : "neg"}>{usd(w.profit7)}<div className="k-dim">{w.pnl7 == null ? "" : `${(w.pnl7 * 100).toFixed(1)}%`}</div></td>
                <td className={w.profit30 == null ? "" : w.profit30 >= 0 ? "pos" : "neg"}>{usd(w.profit30)}<div className="k-dim">{w.pnl30 == null ? "" : `${(w.pnl30 * 100).toFixed(1)}%`}</div></td>
                <td>{(period === "7d" ? w.tokens7 : w.tokens30) ?? "—"}</td>
                <td>{hold(period === "7d" ? w.hold7 : w.hold30)}</td>
                <td className="k-dim">{ago(w.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && rows.length === 0 && <div className="k-empty">No wallets match these filters yet.</div>}
      </div>

      <ul className="k-cards">
        {rows.map((w) => (
          <li key={w.address} className="k-card">
            <Who w={w} />
            <dl className="k-grid">
              <div><dt>7D win rate</dt><dd className={tone(w.wr7)}>{pct(w.wr7)}</dd></div>
              <div><dt>30D win rate</dt><dd className={tone(w.wr30)}>{pct(w.wr30)}</dd></div>
              <div><dt>7D profit</dt><dd className={w.profit7 != null && w.profit7 < 0 ? "neg" : "pos"}>{usd(w.profit7)}</dd></div>
              <div><dt>30D profit</dt><dd className={w.profit30 != null && w.profit30 < 0 ? "neg" : "pos"}>{usd(w.profit30)}</dd></div>
              <div><dt>Tokens {period.toUpperCase()}</dt><dd>{(period === "7d" ? w.tokens7 : w.tokens30) ?? "—"}</dd></div>
              <div><dt>Avg hold</dt><dd>{hold(period === "7d" ? w.hold7 : w.hold30)}</dd></div>
            </dl>
            <div className="k-dim" style={{ marginTop: 6 }}>Updated {ago(w.updatedAt)}</div>
          </li>
        ))}
        {data && rows.length === 0 && <li className="k-empty">No wallets match these filters yet.</li>}
      </ul>
    </div>
  );
}

