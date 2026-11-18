"use client";
import { useMemo, useState } from "react";
import { RefreshCw, Wallet } from "lucide-react";
import { usePoll } from "@/components/use-poll";

type Position = {
  mint: string; symbol: string | null; status: string; openedAt: string | null; passedAt: string | null; ageH: number | null;
  confidence: number | null; score: number | null; entryPrice: number; entryMcap: number | null; curPrice: number | null;
  curMcap: number | null; markedAt: string | null; costUsd: number; valueUsd: number | null; gainPct: number | null;
  peakGainPct: number | null; closedAt: string | null; realizedPnlUsd: number | null; exitReason: string | null;
};
type Decision = {
  mint: string; symbol: string | null; name: string | null; passedAt: string | null; decidedAt: string | null; ageH: number | null;
  priceUsd: number | null; mcapUsd: number | null; liqUsd: number | null; confidence: number | null; score: number | null;
  action: string; reason: string;
};
type Summary = {
  config: { mode: string; ticketUsd: number; maxMcapUsd: number; minAgeH: number; takeProfitX: number; startUsd: number; slippageBps: number; feePct: number; feeMinUsd: number };
  epochAt: string | null;
  book: { startUsd: number; fundedUsd: number; topupsUsd: number; cashUsd: number; openValueUsd: number; equityUsd: number; realizedPnlUsd: number;
    unrealizedPnlUsd: number; totalPnlUsd: number; open: number; closed: number; decided: number; bought: number; skipped: number };
  skipBuckets: Record<string, number>;
  positions: Position[];
  decisions: Decision[];
};

const usd = (n: number | null | undefined, d = 2) => (n == null ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d })}`);
const mc = (n: number | null) => (n == null ? "—" : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : `$${(n / 1e3).toFixed(1)}k`);
const pct = (n: number | null) => (n == null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`);
const cls = (n: number | null) => (n == null ? "neutral" : n > 0 ? "positive" : n < 0 ? "negative" : "neutral");
const ist = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) + " IST" : "—");
const age = (h: number | null) => (h == null ? "—" : h < 1 ? `${Math.round(h * 60)}m` : h < 48 ? `${h.toFixed(1)}h` : `${(h / 24).toFixed(1)}d`);
const gmgn = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;

export function PaperBook() {
  const { data, error, loading, reload } = usePoll<Summary>("/api/paper", 15000);
  const [tab, setTab] = useState<"positions" | "decisions" | "skips">("positions");
  return (
    <div className="paper-page">
      <div className="page-eyebrow"><span>Paper only · no real orders · refreshes every 15s</span></div>
      <div className="section-heading">
        <div><h1>Paper book</h1></div>
        <button className="outline-control" disabled={loading} onClick={() => void reload()}>
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>
      {error && <div className="notice error" role="alert">Couldn’t refresh the paper book. {data ? "Showing the last received data." : ""}</div>}
      {!data ? (
        <div className="loading-state" role="status"><Wallet size={25} /><h2>{error ? "Paper book unavailable" : "Loading paper book"}</h2></div>
      ) : (
        <Content d={data} tab={tab} setTab={setTab} />
      )}
    </div>
  );
}

function Content({ d, tab, setTab }: { d: Summary; tab: string; setTab: (t: "positions" | "decisions" | "skips") => void }) {
  const c = d.config;
  const b = d.book;
  const skips = useMemo(() => d.decisions.filter((x) => x.action === "skipped"), [d.decisions]);
  return (
    <>
      <p className="paper-rule">
        Rule ({c.mode}): every token at Keel&apos;s first alert gets one decision. Buy {usd(c.ticketUsd, 0)} when market cap &lt; {mc(c.maxMcapUsd)} and age ≥ {c.minAgeH}h;
        sell the full position at {c.takeProfitX}x vs entry. Everything else goes to the read-only skip log. Fills at the DexScreener mark with {c.slippageBps} bps slippage and a {c.feePct}% fee (min {usd(c.feeMinUsd)}).
        Book started {ist(d.epochAt)} with {usd(c.startUsd, 0)} virtual cash.
      </p>
      <div className="paper-stats">
        <Stat label="Equity" value={usd(b.equityUsd)} />
        <Stat label="Total P&L" value={usd(b.totalPnlUsd)} tone={b.totalPnlUsd} />
        <Stat label="Realized" value={usd(b.realizedPnlUsd)} tone={b.realizedPnlUsd} />
        <Stat label="Unrealized" value={usd(b.unrealizedPnlUsd)} tone={b.unrealizedPnlUsd} />
        <Stat label="Cash" value={usd(b.cashUsd)} />
        <Stat label="Funded" value={usd(b.fundedUsd, 0)} hint={b.topupsUsd ? `incl. ${usd(b.topupsUsd, 0)} virtual top-ups` : undefined} />
        <Stat label="Open / closed" value={`${b.open} / ${b.closed}`} />
        <Stat label="Decided" value={`${b.decided} (${b.bought} bought · ${b.skipped} skipped)`} />
      </div>
      {Object.keys(d.skipBuckets).length > 0 && (
        <div className="paper-buckets">
          {Object.entries(d.skipBuckets).map(([k, v]) => <span key={k} className="count-pill">{k}: {v}</span>)}
        </div>
      )}
      <div className="paper-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "positions"} onClick={() => setTab("positions")}>Positions ({d.positions.length})</button>
        <button role="tab" aria-selected={tab === "decisions"} onClick={() => setTab("decisions")}>Tokens ({d.decisions.length})</button>
        <button role="tab" aria-selected={tab === "skips"} onClick={() => setTab("skips")}>Skip log ({skips.length})</button>
      </div>
      <div className="paper-table-wrap">
        {tab === "positions" && <Positions rows={d.positions} />}
        {tab === "decisions" && <Decisions rows={d.decisions} />}
        {tab === "skips" && <Decisions rows={skips} />}
      </div>
    </>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: number; hint?: string }) {
  return (
    <div className="paper-stat">
      <span>{label}</span>
      <b className={tone == null ? "" : cls(tone)}>{value}</b>
      {hint && <small>{hint}</small>}
    </div>
  );
}

function Token({ mint, symbol }: { mint: string; symbol: string | null }) {
  return (
    <span className="paper-token">
      <a href={`/tokens/${mint}`}>{symbol ?? mint.slice(0, 6)}</a>{" "}
      <a href={gmgn(mint)} target="_blank" rel="noreferrer" className="paper-gmgn">GMGN ↗</a>
    </span>
  );
}

function Positions({ rows }: { rows: Position[] }) {
  if (!rows.length) return <p className="empty-copy">No paper positions yet. The first buy happens when a token under the cap and at least 1h old reaches its first alert.</p>;
  return (
    <table className="paper-table tabular">
      <thead><tr><th>Token</th><th>Status</th><th>Opened</th><th>Age at entry</th><th>Conf.</th><th>Entry MC</th><th>Now MC</th><th>Gain</th><th>Peak</th><th>Cost</th><th>Value / P&L</th><th>Exit</th></tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.mint}>
            <td><Token mint={p.mint} symbol={p.symbol} /></td>
            <td>{p.status}</td>
            <td>{ist(p.openedAt)}</td>
            <td>{age(p.ageH)}</td>
            <td>{p.confidence ?? "—"}</td>
            <td>{mc(p.entryMcap)}</td>
            <td>{mc(p.curMcap)}</td>
            <td className={cls(p.gainPct)}>{pct(p.gainPct)}</td>
            <td className={cls(p.peakGainPct)}>{pct(p.peakGainPct)}</td>
            <td>{usd(p.costUsd)}</td>
            <td className={cls(p.status === "open" ? (p.valueUsd ?? 0) - p.costUsd : p.realizedPnlUsd)}>
              {p.status === "open" ? usd(p.valueUsd) : usd(p.realizedPnlUsd)}
            </td>
            <td>{p.exitReason ? `${p.exitReason} · ${ist(p.closedAt)}` : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Decisions({ rows }: { rows: Decision[] }) {
  if (!rows.length) return <p className="empty-copy">No decisions yet. Tokens appear here when they reach Keel&apos;s first alert.</p>;
  return (
    <table className="paper-table tabular">
      <thead><tr><th>Token</th><th>First alert</th><th>Decided</th><th>Age</th><th>MC</th><th>Liq</th><th>Conf.</th><th>Score</th><th>Action</th><th>Reason</th></tr></thead>
      <tbody>
        {rows.map((x) => (
          <tr key={x.mint}>
            <td><Token mint={x.mint} symbol={x.symbol} /></td>
            <td>{ist(x.passedAt)}</td>
            <td>{ist(x.decidedAt)}</td>
            <td>{age(x.ageH)}</td>
            <td>{mc(x.mcapUsd)}</td>
            <td>{mc(x.liqUsd)}</td>
            <td>{x.confidence ?? "—"}</td>
            <td>{x.score ?? "—"}</td>
            <td className={x.action === "bought" ? "positive" : "neutral"}>{x.action}</td>
            <td>{x.reason}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
