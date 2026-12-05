"use client";

import { useMemo, useState } from "react";
import { compactUsd, fmtAge, fmtTime } from "@/lib/format";
import { BACKTEST, GROUP_LABEL } from "@/lib/callouts/group";
import { draftThesis } from "@/lib/callouts/draft";
import type { CalloutRow, GroupStat } from "@/lib/callouts/load";

type Stats = {
  candidates: number; allowed: number; watch: number; strong: number; excluded: number;
  allowedStat: GroupStat; watchStat: GroupStat; strongStat: GroupStat; allStat: GroupStat;
};
type SortKey = "newest" | "move" | "momentum" | "entry" | "peak";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "newest", label: "Newest lock" }, { key: "move", label: "Move since lock" }, { key: "peak", label: "Peak x" },
  { key: "momentum", label: "Momentum" }, { key: "entry", label: "Entry mcap" },
];
const x = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}x`);
const num = (v: number | null) => (v == null ? "—" : String(Math.round(v)));

function sortRows(rows: CalloutRow[], key: SortKey): CalloutRow[] {
  const val = (r: CalloutRow): number => {
    if (key === "newest") return Date.parse(r.lockedAt);
    if (key === "move") return r.xNow ?? -1;
    if (key === "peak") return r.xPeak ?? -1;
    if (key === "momentum") return r.momentumNow ?? r.momentumAtLock ?? -1;
    return r.entryMcap ?? Infinity;
  };
  const out = [...rows];
  out.sort((a, b) => (key === "entry" ? val(a) - val(b) : val(b) - val(a)));
  return out;
}

function Badge({ r }: { r: CalloutRow }) {
  const cls = r.group === "strong" ? "good" : r.group === "allowed" ? "warn" : "";
  return (
    <>
      <span className={`k-tag ${cls}`}>{GROUP_LABEL[r.group]}</span>
      {r.group === "allowed" || r.group === "strong" ? <span className="k-tag bad" title="About 70% of similar locks ended dead in the backtest">High risk</span> : null}
    </>
  );
}

function Links({ r }: { r: CalloutRow }) {
  return (
    <span className="k-co-links">
      <a href={`/tokens/${r.mint}`}>Keel</a> · <a href={`https://gmgn.ai/sol/token/${r.mint}`} target="_blank" rel="noreferrer">GMGN</a> · <a href={`https://pump.fun/coin/${r.mint}`} target="_blank" rel="noreferrer">pump.fun</a>
    </span>
  );
}

function Bars({ r }: { r: CalloutRow }) {
  // mcap vs lock: lock = 1x, then peak and now, on a shared scale.
  const items = [{ k: "lock", v: 1 }, { k: "peak", v: r.xPeak ?? 1 }, { k: "now", v: r.xNow ?? 0 }];
  const max = Math.max(1.5, ...items.map((i) => i.v));
  return (
    <svg viewBox="0 0 120 34" className="k-co-bars" role="img" aria-label="Market cap versus lock">
      {items.map((it, i) => {
        const h = Math.max(1, (it.v / max) * 28);
        return <rect key={it.k} x={8 + i * 38} y={30 - h} width={26} height={h} rx={3} className={`k-co-bar-${it.k}`} />;
      })}
      <line x1="2" x2="118" y1={30 - (1 / max) * 28} y2={30 - (1 / max) * 28} className="k-co-one" />
    </svg>
  );
}

function CopyDraft({ r }: { r: CalloutRow }) {
  const [state, setState] = useState<"idle" | "ok" | "err">("idle");
  return (
    <button
      type="button"
      className="k-btn"
      onClick={async () => {
        const text = draftThesis(r);
        try {
          await navigator.clipboard.writeText(text);
          setState("ok");
        } catch {
          window.prompt("Copy this draft:", text);
          setState("err");
        }
        setTimeout(() => setState("idle"), 2500);
      }}
    >
      {state === "ok" ? "Copied" : "Draft thesis"}
    </button>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="k-co-stat">
      <span>{label}</span>
      <b>{value}</b>
      {sub ? <i>{sub}</i> : null}
    </div>
  );
}

export function CalloutsView({ rows, stats, generatedAt }: { rows: CalloutRow[]; stats: Stats; generatedAt: string }) {
  const [sort, setSort] = useState<SortKey>("newest");
  const [view, setView] = useState<"table" | "cards">("table");
  const [showExcluded, setShowExcluded] = useState(false);
  const [filter, setFilter] = useState<"all" | "allowed" | "watch">("all");
  const [now] = useState(() => Date.parse(generatedAt));

  const shown = useMemo(() => {
    let list = rows.filter((r) => (showExcluded ? true : r.group !== "excluded"));
    if (filter === "allowed") list = list.filter((r) => r.group === "allowed" || r.group === "strong");
    if (filter === "watch") list = list.filter((r) => r.group === "watch" || r.group === "strong");
    return sortRows(list, sort);
  }, [rows, sort, showExcluded, filter]);

  const a = stats.allowedStat;
  return (
    <>
      <section className="k-co-stats">
        <Stat label="Candidates now" value={String(stats.candidates)} sub={`${stats.allowed} allowed (${stats.strong} strong) · ${stats.watch} watch-only`} />
        <Stat label="Allowed: reached 2x" value={a.n ? `${a.hit2}%` : "—"} sub={`n=${a.n} locks · backtest ${BACKTEST.allowed.twoXFirst}% 2x-first`} />
        <Stat label="Allowed: dead" value={a.n ? `${a.dead}%` : "—"} sub={`stage dead now · backtest ${BACKTEST.allowed.dead}%`} />
        <Stat label="Allowed: peak 1.2x / 1.5x" value={a.n ? `${a.hit12}% / ${a.hit15}%` : "—"} sub={`median peak ${a.medianPeakX ? `${a.medianPeakX.toFixed(2)}x` : "—"}`} />
        <Stat label="Strong (allowed + KOL/smart)" value={stats.strongStat.n ? `${stats.strongStat.hit2}% 2x` : "—"} sub={`n=${stats.strongStat.n} · backtest ${BACKTEST.strong.twoXFirst}% (n=${BACKTEST.strong.n}, tentative)`} />
        <Stat label="Watch-type reached 2x" value={stats.watchStat.n ? `${stats.watchStat.hit2}%` : "—"} sub={`n=${stats.watchStat.n} · dead ${stats.watchStat.dead}% · backtest ${BACKTEST.watch.twoXFirst}%`} />
        <Stat label="All locks reached 2x" value={`${stats.allStat.hit2}%`} sub={`n=${stats.allStat.n} · dead ${stats.allStat.dead}%`} />
      </section>
      <p className="k-dim k-co-note">
        Allowed = fresh pump.fun launch, lock conf 80+, entry under $50k, momentum 60+. Watch-only = 3+ GMGN KOLs or 60+ smart wallets. Strong = both. Allowed is where the 2x runners are, but about 70% end dead and fast tokens peak in roughly 17–35 minutes, so a manual call after an alert is usually near the top. Bundler share and confidence above 85 are not used. Group stats are over all locks since the fresh start, from stored data.
      </p>

      <section className="k-co-controls">
        <div className="k-seg">{SORTS.map((s) => <button key={s.key} type="button" aria-pressed={sort === s.key} onClick={() => setSort(s.key)}>{s.label}</button>)}</div>
        <div className="k-seg">
          {(["all", "allowed", "watch"] as const).map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "All groups" : f === "allowed" ? "Allowed" : "Watch-only"}</button>)}
        </div>
        <div className="k-seg">
          <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
          <button type="button" aria-pressed={view === "cards"} onClick={() => setView("cards")}>Cards</button>
        </div>
        <label className="k-dim"><input type="checkbox" checked={showExcluded} onChange={(e) => setShowExcluded(e.target.checked)} /> Show excluded ({stats.excluded})</label>
      </section>

      {shown.length === 0 ? <p className="k-dim">No candidates right now.</p> : view === "table" ? (
        <div className="k-co-scroll">
          <table className="k-cap-table k-co-table">
            <thead>
              <tr><th>Token</th><th>Group</th><th>Locked (IST)</th><th>Entry</th><th>Now</th><th>x lock</th><th>Peak x</th><th>Mom</th><th>Holders</th><th>Vol/MC</th><th>KOL / smart</th><th>Stage</th><th>FOMO</th><th>Links</th><th /></tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.mint} className={r.group === "excluded" ? "k-co-ex" : ""}>
                  <td><a href={`/tokens/${r.mint}`}><b>{r.symbol ?? r.mint.slice(0, 4)}</b></a></td>
                  <td><Badge r={r} />{r.group === "excluded" ? <div className="k-dim">{r.reasons.join("; ")}</div> : null}</td>
                  <td>{fmtTime(r.lockedAt)}<div className="k-dim">{fmtAge(r.lockedAt, now)} ago</div></td>
                  <td>{compactUsd(r.entryMcap)}</td>
                  <td>{compactUsd(r.curMcap)}</td>
                  <td className={(r.xNow ?? 1) >= 1 ? "pos" : "neg"}>{x(r.xNow)}</td>
                  <td>{x(r.xPeak)}</td>
                  <td>{num(r.momentumNow)}<div className="k-dim">lock {num(r.momentumAtLock)}</div></td>
                  <td>{r.holders ?? "—"}</td>
                  <td>{r.volMc == null ? "—" : r.volMc.toFixed(2)}</td>
                  <td>{num(r.kol)} / {num(r.smart)}</td>
                  <td>{r.stage ?? "—"}</td>
                  <td>{r.fomoTheses ?? "—"}</td>
                  <td><Links r={r} /></td>
                  <td><CopyDraft r={r} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="k-co-cards">
          {shown.map((r) => (
            <article key={r.mint} className={`k-life-panel k-co-card${r.group === "excluded" ? " k-co-ex" : ""}`}>
              <h2><a href={`/tokens/${r.mint}`}>{r.symbol ?? r.mint.slice(0, 4)}</a> <Badge r={r} /></h2>
              <p className="k-dim">Locked {fmtTime(r.lockedAt)} · {fmtAge(r.lockedAt, now)} ago · {r.stage ?? "stage —"}{r.group === "excluded" ? ` · ${r.reasons.join("; ")}` : ""}</p>
              <Bars r={r} />
              <dl className="k-grid">
                <div><dt>Entry → now</dt><dd>{compactUsd(r.entryMcap)} → {compactUsd(r.curMcap)} ({x(r.xNow)})</dd></div>
                <div><dt>Peak</dt><dd>{x(r.xPeak)}</dd></div>
                <div><dt>Momentum</dt><dd>{num(r.momentumNow)} (lock {num(r.momentumAtLock)})</dd></div>
                <div><dt>Holders · vol/MC</dt><dd>{r.holders ?? "—"} · {r.volMc == null ? "—" : r.volMc.toFixed(2)}</dd></div>
                <div><dt>KOL / smart</dt><dd>{num(r.kol)} / {num(r.smart)}</dd></div>
                <div><dt>FOMO theses</dt><dd>{r.fomoTheses ?? "not loaded"}</dd></div>
              </dl>
              <div className="k-card-actions"><CopyDraft r={r} /><Links r={r} /></div>
            </article>
          ))}
        </div>
      )}
      <p className="k-dim">FOMO thesis counts come from the cache only (open a token page to load them). Time shown in IST. Not financial advice.</p>
    </>
  );
}
