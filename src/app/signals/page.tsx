import Link from "next/link";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtTime, shortAddress, signedPct } from "@/lib/format";
import { listSignals, positionsSummary, type Position, type Signal } from "@/lib/signals/read";
import { SIGNALS_CONFIG } from "@/lib/signals/rules";
import { AutoRefresh } from "./refresh";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Signals" };

const tone = (n: number | null | undefined) => (n == null ? "" : n > 0 ? "pos" : n < 0 ? "neg" : "");
const usd = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "-" : n > 0 ? "+" : ""}$${Math.abs(n).toFixed(2)}`);
const gmgn = (mint: string) => `https://gmgn.ai/sol/token/${mint}`;

async function load() {
  try {
    const db = await getDb();
    const [sig, pos] = await Promise.all([listSignals(db, { limit: "100" }), positionsSummary(db)]);
    return { sig, pos, error: null as string | null };
  } catch (error) {
    console.error("[keel] signals page", error);
    return { sig: null, pos: null, error: "Couldn’t load signals." };
  }
}

export default async function SignalsPage() {
  const { sig, pos, error } = await load();
  const s = pos?.summary;
  return (
    <div className="k-page">
      <AutoRefresh ms={60_000} />
      <header className="k-head">
        <div>
          <div className="k-brand"><Link href="/">Keel</Link> · Signals</div>
          <h1>Paper signals</h1>
          <p className="k-sub">
            Paper only, no real trades. Rules {SIGNALS_CONFIG.version} run every pipeline tick on Conf80 locks made after{" "}
            {s?.startedAt ? fmtTime(s.startedAt) : "start"}. ${SIGNALS_CONFIG.baseSizeUsd} per entry from a ${SIGNALS_CONFIG.startBankUsd} book.
          </p>
        </div>
        <Link className="k-btn" href="/">Tokens</Link>
      </header>
      {error && <div className="k-note" role="alert">{error}</div>}
      {s && (
        <div className="k-stats">
          <div className="k-stat"><span>Equity</span><b className={tone(s.equityUsd - s.startBankUsd)}>${s.equityUsd.toFixed(2)}</b></div>
          <div className="k-stat"><span>P&amp;L</span><b className={tone(s.pnlPct)}>{signedPct(s.pnlPct)}</b></div>
          <div className="k-stat"><span>Realized / unrealized</span><b>{usd(s.realizedUsd)} / {usd(s.unrealizedUsd)}</b></div>
          <div className="k-stat"><span>Cash</span><b>${s.cashUsd.toFixed(2)}</b></div>
          <div className="k-stat"><span>Open</span><b>{s.openPositions}</b></div>
          <div className="k-stat"><span>Win rate</span><b>{s.winRatePct == null ? "—" : `${s.winRatePct.toFixed(0)}% (${s.wins}/${s.closedTrades})`}</b></div>
        </div>
      )}
      {pos && (
        <section className="k-sec">
          <h2>Open positions</h2>
          {pos.open.length ? <ul className="k-list">{pos.open.map((p) => <PositionItem key={p.mint} p={p} />)}</ul> : <div className="k-empty">No open positions.</div>}
        </section>
      )}
      {sig && (
        <section className="k-sec">
          <h2>Signal log</h2>
          {sig.signals.length
            ? <ul className="k-list">{sig.signals.map((x) => <SignalItem key={x.id} s={x} />)}</ul>
            : <div className="k-empty">No signals yet. The first BUY appears when a fresh Conf80 lock passes the gates.</div>}
        </section>
      )}
    </div>
  );
}

function PositionItem({ p }: { p: Position }) {
  return (
    <li className="k-card">
      <div className="k-card-top">
        <a className="k-sym" href={gmgn(p.mint)} target="_blank" rel="noreferrer"><b>{p.symbol ?? shortAddress(p.mint)}</b></a>
        <span className={`k-pill ${p.status}`}>{p.status}{p.entryNo > 1 ? ` · #${p.entryNo}` : ""}</span>
      </div>
      <dl className="k-grid">
        <div><dt>Gain</dt><dd className={tone(p.gainPct)}>{signedPct(p.gainPct)}</dd></div>
        <div><dt>Off peak</dt><dd>{p.drawdownPct == null ? "—" : `−${p.drawdownPct.toFixed(1)}%`}</dd></div>
        <div><dt>MC entry → now</dt><dd>{compactUsd(p.entryMcapUsd)} → {compactUsd(p.lastMcapUsd)}</dd></div>
        <div><dt>Conf entry → now</dt><dd>{p.entryConfidence ?? "—"} → {p.lastConfidence ?? "—"}</dd></div>
        <div><dt>Left</dt><dd>{Math.round((p.remainingFraction ?? 0) * 100)}% of ${p.sizeUsd?.toFixed(0)}</dd></div>
        <div><dt>P&amp;L (real / open)</dt><dd>{usd(p.tradeRealizedUsd)} / <span className={tone(p.unrealizedUsd)}>{usd(p.unrealizedUsd)}</span></dd></div>
      </dl>
    </li>
  );
}

function SignalItem({ s }: { s: Signal }) {
  return (
    <li className="k-card">
      <div className="k-card-top">
        <div className="k-sym">
          <span className={`k-pill ${s.type}`}>{s.type.replace("_", " ")}</span>
          <a href={gmgn(s.mint)} target="_blank" rel="noreferrer"><b>{s.symbol ?? shortAddress(s.mint)}</b></a>
          {s.sourceLabel ? <span className="k-pill">{s.sourceLabel}</span> : null}
        </div>
        <span className="k-dim">{fmtTime(s.createdAt).split(", ")[1]}</span>
      </div>
      <div className="k-reason">{s.reason}</div>
      <div className="k-dim">
        MC {compactUsd(s.mcapUsd)} · conf {s.confidence ?? "—"} · gain {signedPct(s.gainPct)} · off peak {s.drawdownPct == null ? "—" : `${s.drawdownPct.toFixed(1)}%`}
        {s.sizeUsd != null && ` · $${s.sizeUsd.toFixed(2)}`}
        {s.pnlUsd != null && <> · <span className={tone(s.pnlUsd)}>{usd(s.pnlUsd)}</span></>}
        {s.tradePnlUsd != null && <> · trade <span className={tone(s.tradePnlUsd)}>{usd(s.tradePnlUsd)}</span></>}
        {s.band && ` · ${s.band}`}
      </div>
    </li>
  );
}
