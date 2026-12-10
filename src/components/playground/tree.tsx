"use client";

import { useState } from "react";
import { VERDICT_LABEL, hoursText, type PlayStage, type PlayToken, type PlayWallet } from "@/lib/playground/model";
import { gmgnWallet, short, usd, xs } from "@/lib/ui/format";

function CopyAddr({ address }: { address: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="pg-copy"
      onClick={() => {
        void navigator.clipboard?.writeText(address).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1200);
        }).catch(() => setDone(false));
      }}
    >
      {done ? "copied" : short(address)}
    </button>
  );
}

function SnapLine({ s }: { s: { mcap: number | null; liq: number | null; holders: number | null; momentum: number | null; smart: number | null; kol: number | null } }) {
  return (
    <span className="pg-metrics">
      <span>MC {usd(s.mcap)}</span>
      <span>Liq {usd(s.liq)}</span>
      <span>Holders {s.holders == null ? "—" : Math.round(s.holders)}</span>
      <span>Mom {s.momentum == null ? "—" : Math.round(s.momentum)}</span>
      <span>Smart {s.smart == null ? "—" : Math.round(s.smart)}</span>
      <span>KOL {s.kol == null ? "—" : Math.round(s.kol)}</span>
    </span>
  );
}

function WalletRow({ w }: { w: PlayWallet }) {
  return (
    <li>
      <span className="pg-w-id">
        <CopyAddr address={w.address} />
        <a href={gmgnWallet(w.address)} target="_blank" rel="noopener noreferrer">GMGN</a>
        {w.name ? <b>{w.name}</b> : <span className="dim">no name stored</span>}
      </span>
      <span className="pg-tags">{w.tags.map((t) => <i key={t}>{t}</i>)}</span>
      <span className="dim">{w.source}</span>
      <span className="num">
        {w.at ? new Date(w.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—"}
        {w.sol != null ? ` · ${w.sol.toFixed(2)} SOL` : ""}
        {w.usd != null ? ` · ${usd(w.usd)}` : ""}
        {w.win30 != null ? ` · 30d win ${(w.win30 * (w.win30 <= 1 ? 100 : 1)).toFixed(0)}%` : ""}
        {w.pnl30 != null ? ` · pnl ${w.pnl30.toFixed(2)}` : ""}
        {w.profit30 != null ? ` · profit ${usd(w.profit30)}` : ""}
        {w.buys30 != null ? ` · ${Math.round(w.buys30)} buys/30d` : ""}
      </span>
    </li>
  );
}

export function TokenTree({ token }: { token: PlayToken }) {
  const phase = token.phase;
  return (
    <div className="pg-tree">
      <div className="pg-phase">
        <div>
          <span>Lock</span>
          <b>{usd(phase.lock.mcap)}</b>
          <SnapLine s={phase.lock} />
        </div>
        <div>
          <span>{token.migrated ? "Migration" : token.mig === "pre" ? "Still on curve" : "Locked after migration"}</span>
          <b>{token.migratedAt ? hoursText(token.hoursToMig) : token.migrated ? "time not stored" : "—"}</b>
          {phase.mig ? <SnapLine s={phase.mig} /> : <small className="dim">{token.mig === "pre" && !token.migrated ? "No graduation stored after this lock." : "No migration snapshot."}</small>}
        </div>
        <div>
          <span>Peak {token.suspect ? "· suspect" : ""}</span>
          <b>{xs(token.peakX)} · {hoursText(token.hoursToPeak)}</b>
          {phase.peak ? <SnapLine s={phase.peak} /> : <small className="dim">Peak market cap was not stored.</small>}
        </div>
      </div>
      <ol className="pg-rail">
        {token.stages.map((s) => <Stage key={s.key} s={s} entry={token.entry} />)}
      </ol>
      <section className="pg-wallets">
        <h3>Wallets</h3>
        <p>{token.walletNote}</p>
        {token.smartPath.some((p) => p.n != null) ? (
          <p className="pg-smartpath">
            {token.smartPath.map((p) => (
              <span key={p.label}><small>{p.label}</small><b>{p.n == null ? "—" : Math.round(p.n)}</b></span>
            ))}
          </p>
        ) : null}
        {token.wallets.length ? (
          <ul>
            {token.wallets.map((w) => <WalletRow key={w.address} w={w} />)}
          </ul>
        ) : (
          <p className="dim">No wallet addresses are stored for this token. Counts above are only shown when a snapshot or score row had them. A live GMGN holder pull is not part of this page.</p>
        )}
        {token.walletMore ? <p className="dim">{token.walletMore} more wallets are stored and not listed here.</p> : null}
      </section>
    </div>
  );
}

function Stage({ s, entry }: { s: PlayStage; entry: number | null }) {
  const x = entry && entry > 0 && s.mcap != null ? s.mcap / entry : null;
  return (
    <li className={`tone-${s.tone}`}>
      <span className="pg-node" aria-hidden />
      <div>
        <header>
          <b>{s.label}</b>
          <span className={`pg-v v-${s.verdict}`}>{VERDICT_LABEL[s.verdict]}</span>
          <span className="dim">{s.hours == null ? "" : hoursText(s.hours)}</span>
          {x != null ? <span className="num">{xs(x)}</span> : null}
        </header>
        <SnapLine s={s} />
        {s.detail ? <p>{s.detail}</p> : null}
      </div>
    </li>
  );
}
