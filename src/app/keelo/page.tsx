import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { loadKeelo, type KeeloPos } from "@/lib/keelo/load";
import { RULES_TEXT } from "@/lib/keelo/rules";
import { KeeloRefresher } from "@/components/keelo/refresher";
import "../intel/intel.css";
import "./keelo.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Keelo · paper trader" };
export const viewport = { themeColor: "#07090d", width: "device-width", initialScale: 1, viewportFit: "cover" } as const;

const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sgn = (v: number) => `${v >= 0 ? "+" : ""}${usd(v)}`;
const mc = (v: number | null) => (v == null ? "—" : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${(v / 1e3).toFixed(1)}K`);
const xx = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}x`);
const ist = (t: number | null) => (t == null ? "—" : new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Calcutta", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) + " IST");
const cls = (v: number) => (v > 0 ? "up" : v < 0 ? "dn" : "");
const tok = (mint: string, s: string) => <a href={`https://gmgn.ai/sol/token/${mint}`} target="_blank" rel="noreferrer">${s}</a>;

function OpenRow({ p }: { p: KeeloPos }) {
  return (
    <tr>
      <td>{tok(p.mint, p.symbol)}<span className="ko-tag">{p.tier}</span></td>
      <td>{usd(p.cost)}</td>
      <td>{mc(p.entryMcap)}</td>
      <td>{mc(p.nowMcap)}</td>
      <td className={cls(p.pnl)}>{sgn(p.pnl)} ({p.pnlPct.toFixed(0)}%)</td>
      <td>{xx(p.nowX)}</td>
      <td>{xx(p.peakX)}</td>
      <td>{p.next}</td>
      <td>{xx(p.stopX)}{p.tp1Done ? " trail" : " hard"}</td>
      <td>{ist(p.openedAt)}</td>
      <td className="wrap">{p.reason}</td>
    </tr>
  );
}

export default async function KeeloPage() {
  const v = await loadKeelo(await getDb());
  const s = v.lastRun?.summary ?? {};
  return (
    <main className="ki-root">
      <KeeloRefresher />
      <div className="ki-wrap">
        <header className="ki-head">
          <div>
            <h1>Keelo</h1>
            <p>Paper trader on Keel Intel. No real money, wallets or swaps.</p>
          </div>
          <nav className="ki-nav"><Link href="/intel">Keel Intel</Link><Link href="/">Keel</Link></nav>
        </header>

        <section className="ki-stats">
          <div className="ki-hero">
            <div className="ki-hero-main"><label>Equity</label><b className={cls(v.pnl)}>{usd(v.equity)}</b><small>{sgn(v.pnl)} ({((v.pnl / v.bankroll) * 100).toFixed(1)}%) on a {usd(v.bankroll)} paper bankroll. Open positions marked at the last price, before slippage.</small></div>
            <div><label>Cash</label><b>{usd(v.cash)}</b></div>
            <div><label>In positions</label><b>{usd(v.openValue)}</b></div>
            <div><label>Win rate</label><b>{v.winRate == null ? "—" : `${v.winRate.toFixed(0)}%`}</b><small style={{ display: "block", color: "var(--mut)", fontSize: "0.72rem" }}>{v.wins}/{v.total} worth more than cost now</small></div>
            <div><label>Hit 2x</label><b>{v.total ? `${((v.hit2x / v.total) * 100).toFixed(0)}%` : "—"}</b><small style={{ display: "block", color: "var(--mut)", fontSize: "0.72rem" }}>{v.hit2x}/{v.total} peaked 2x+ after buy</small></div>
            <div><label>Realized (closed)</label><b className={cls(v.realized)}>{sgn(v.realized)}</b></div>
            <div><label>Trades</label><b>{v.open.length} open · {v.closed.length} closed</b></div>
          </div>
        </section>
        <p className="ki-live"><i className={v.lastRun?.error ? "bad" : ""} />Last run {ist(v.lastRun?.at ?? null)}{v.lastRun?.error ? ` · error: ${v.lastRun.error}` : ` · ${s.buys ?? 0} buys, ${s.exits ?? 0} sells, ${s.watching ?? 0} watching`}</p>

        <section className="ko-sec">
          <h2>Open positions</h2>
          <div className="ko-scroll">{v.open.length === 0 ? <div className="ko-empty">No open positions.</div> : (
            <table className="ko-t"><thead><tr><th>Token</th><th>Size</th><th>Entry MC</th><th>Now MC</th><th>P&amp;L</th><th>Now</th><th>Peak</th><th>Next TP</th><th>Stop</th><th>Bought</th><th>Why</th></tr></thead>
              <tbody>{v.open.map((p) => <OpenRow key={p.id} p={p} />)}</tbody></table>)}</div>
        </section>

        <section className="ko-sec">
          <h2>Watchlist (waiting for a clean entry)</h2>
          <div className="ko-scroll">{v.watching.length === 0 ? <div className="ko-empty">Nothing on the watchlist.</div> : (
            <table className="ko-t"><thead><tr><th>Token</th><th>Grade</th><th>Watch MC</th><th>Now MC</th><th>Since</th><th>Drops at</th><th>Waiting for</th></tr></thead>
              <tbody>{v.watching.map((w) => <tr key={w.mint}><td>{tok(w.mint, w.symbol)}</td><td>{w.tier}</td><td>{mc(w.refMcap)}</td><td>{mc(w.nowMcap)}</td><td>{ist(w.created)}</td><td>{ist(w.expires)}</td><td className="wrap">{w.reason}</td></tr>)}</tbody></table>)}</div>
        </section>

        <section className="ko-sec">
          <h2>Closed trades</h2>
          <div className="ko-scroll">{v.closed.length === 0 ? <div className="ko-empty">No closed trades yet.</div> : (
            <table className="ko-t"><thead><tr><th>Token</th><th>Size</th><th>Entry MC</th><th>Peak</th><th>Back</th><th>P&amp;L</th><th>Exit</th><th>Closed</th></tr></thead>
              <tbody>{v.closed.map((p) => <tr key={p.id}><td>{tok(p.mint, p.symbol)}<span className="ko-tag">{p.tier}</span></td><td>{usd(p.cost)}</td><td>{mc(p.entryMcap)}</td><td>{xx(p.peakX)}</td><td>{usd(p.proceeds)}</td><td className={cls(p.pnl)}>{sgn(p.pnl)} ({p.pnlPct.toFixed(0)}%)</td><td>{p.closeReason}</td><td>{ist(p.closedAt)}</td></tr>)}</tbody></table>)}</div>
        </section>

        <section className="ko-sec">
          <h2>Fills</h2>
          <div className="ko-scroll">{v.trades.length === 0 ? <div className="ko-empty">No fills yet.</div> : (
            <table className="ko-t"><thead><tr><th>Time</th><th>Token</th><th>Side</th><th>USD</th><th>MC</th><th>x</th><th>Why</th></tr></thead>
              <tbody>{v.trades.map((t, i) => <tr key={i}><td>{ist(t.at)}</td><td>{tok(t.mint, t.symbol)}</td><td className={t.side === "buy" ? "" : "up"}>{t.side} · {t.kind}</td><td>{usd(t.usd)}</td><td>{mc(t.mcap)}</td><td>{xx(t.x)}</td><td className="wrap">{t.reason}</td></tr>)}</tbody></table>)}</div>
        </section>

        <section className="ko-sec">
          <h2>Recently passed or dropped (24h)</h2>
          <div className="ko-scroll">{v.recent.length === 0 ? <div className="ko-empty">None.</div> : (
            <table className="ko-t"><thead><tr><th>Token</th><th>Result</th><th>Grade</th><th>Seen</th><th>Why</th></tr></thead>
              <tbody>{v.recent.map((w) => <tr key={w.mint}><td>{tok(w.mint, w.symbol)}</td><td>{w.status}</td><td>{w.tier}</td><td>{ist(w.created)}</td><td className="wrap">{w.closeReason ?? w.reason}</td></tr>)}</tbody></table>)}</div>
        </section>

        <section className="ko-sec">
          <h2>Rules</h2>
          <div className="ko-rules">{RULES_TEXT.map((g) => <div key={g.h}><h3>{g.h}</h3><ul>{g.lines.map((l) => <li key={l}>{l}</li>)}</ul></div>)}</div>
        </section>
      </div>
    </main>
  );
}
