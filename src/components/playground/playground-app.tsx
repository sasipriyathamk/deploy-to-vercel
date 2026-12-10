"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExtLinks } from "@/components/ui/bits";
import { Avatar } from "@/components/ui/avatar";
import { OutcomeChart, PeakChart, Scatter, TimeChart } from "@/components/playground/charts";
import { NotesPad, downloadNotes, parseNoteFile } from "@/components/playground/notes";
import { ScenarioBoard } from "@/components/playground/scenarios";
import { TokenTree } from "@/components/playground/tree";
import {
  BAND_LABEL,
  CONF_LABEL,
  OPEN_FILTERS,
  OUTCOME_LABEL,
  PEAK_LABEL,
  VERDICT_LABEL,
  applyFilters,
  boardStats,
  hoursText,
  migrationStory,
  outcomeBars,
  peakBins,
  scenarios,
  scatterPoints,
  timeToPeak,
  type ConfBand,
  type McBand,
  type Mig,
  type Outcome,
  type PeakBucket,
  type PlayFilters,
  type PlaygroundPayload,
  type PlayNote,
  type PlayToken,
  type ScenarioId,
  type Verdict,
} from "@/lib/playground/model";
import type { DeepnetsReview } from "@/lib/ui/deepnets";
import { usd, xs } from "@/lib/ui/format";

const PASS_KEY = "keel_write_passcode";

const OUTCOMES: Outcome[] = ["win", "open", "loss"];
const CONFS: ConfBand[] = ["b90", "b85", "b80", "lt80"];
const BANDS: McBand[] = ["u20", "20_50", "50_100", "100_250", "250p"];
const MIGS: Mig[] = ["pre", "post"];
const VERDICTS: Verdict[] = ["chasing", "holding", "watching"];
const PEAKS: PeakBucket[] = ["lt1", "h1_6", "h6", "no2x", "unk"];

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function Chip({ on, children, onClick }: { on: boolean; children: ReactNode; onClick: () => void }) {
  return <button type="button" className={`chip${on ? " on" : ""}`} aria-pressed={on} onClick={onClick}>{children}</button>;
}

export function PlaygroundApp({ data }: { data: PlaygroundPayload }) {
  const [filters, setFilters] = useState<PlayFilters>(OPEN_FILTERS);
  const [view, setView] = useState<"board" | "scenarios">("board");
  const [open, setOpen] = useState<string | null>(null);
  const [scene, setScene] = useState<ScenarioId>("curve-migrated");
  const [notes, setNotes] = useState<PlayNote[]>(data.notes);
  const [pass, setPass] = useState("");
  const [localMode, setLocalMode] = useState(false);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "lock", dir: -1 });

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(PASS_KEY);
      if (saved) setPass(saved);
    } catch { /* ignore */ }
  }, []);

  const rows = useMemo(() => applyFilters(data.tokens, filters), [data.tokens, filters]);
  const stats = useMemo(() => boardStats(rows), [rows]);
  const story = useMemo(() => migrationStory(rows), [rows]);
  const scenes = useMemo(() => scenarios(rows), [rows]);
  const bins = useMemo(() => peakBins(rows), [rows]);
  const timing = useMemo(() => timeToPeak(rows, data.loadedAt), [rows, data.loadedAt]);
  const byBand = useMemo(() => outcomeBars(rows, "mcBand"), [rows]);
  const byVerdict = useMemo(() => outcomeBars(rows, "verdict"), [rows]);
  const dots = useMemo(() => scatterPoints(rows), [rows]);
  const byMint = useMemo(() => new Map(data.tokens.map((t) => [t.mint, t])), [data.tokens]);
  const noteCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of notes) if (n.mint) m.set(n.mint, (m.get(n.mint) ?? 0) + 1);
    return m;
  }, [notes]);

  const sorted = useMemo(() => {
    const value = (t: PlayToken): number | string | null => {
      switch (sort.key) {
        case "token": return t.symbol;
        case "verdict": return t.verdict;
        case "conf": return t.conf;
        case "mig": return t.mig === "pre" ? (t.migrated ? 1 : 0) : 2;
        case "mc": return t.entry;
        case "peak": return t.suspect ? null : t.peakX;
        case "hours": return t.hoursToPeak != null && t.hoursToPeak >= 0 ? t.hoursToPeak : null;
        case "now": return t.nowX;
        case "result": return t.outcome === "win" ? 2 : t.outcome === "open" ? 1 : 0;
        default: return t.lockAt;
      }
    };
    const text = sort.key === "token" || sort.key === "verdict";
    return [...rows].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      if (x == null && y == null) return b.lockAt - a.lockAt;
      if (x == null) return 1;
      if (y == null) return -1;
      const c = text ? String(x).localeCompare(String(y)) : Number(x) - Number(y);
      return c * sort.dir;
    });
  }, [rows, sort]);

  const late = sorted.filter((t) => t.outcome === "win" && t.peakBucket === "h6" && !t.suspect).slice(0, 8);
  const set = (patch: Partial<PlayFilters>) => setFilters((f) => ({ ...f, ...patch }));

  function openToken(mint: string) {
    setOpen((cur) => cur === mint ? null : mint);
  }

  function detail(token: PlayToken) {
    return (
      <div className="pg-detail">
        <TokenTree token={token} />
        <NotesPad
          title={`${token.symbol} notes`}
          hint="Your read of this token. Stored with the other Keel token notes when the write passcode is accepted."
          notes={notes}
          scope="token"
          mint={token.mint}
          pass={pass}
          localMode={localMode}
          onPass={setPass}
          onLocalMode={() => setLocalMode(true)}
          onChange={setNotes}
        />
      </div>
    );
  }

  async function importNotes(file: File) {
    const text = await file.text();
    let incoming: ReturnType<typeof parseNoteFile> = [];
    try { incoming = parseNoteFile(text); } catch { return; }
    if (!incoming.length) return;
    if (localMode) {
      const added: PlayNote[] = incoming.map((n, i) => ({
        id: -Date.now() - i, scope: n.scope, mint: n.mint, body: n.body, topic: n.topic, tag: n.tag,
        createdAt: Date.now(), updatedAt: Date.now(),
      }));
      setNotes((cur) => [...added, ...cur]);
      return;
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (pass.trim()) headers["x-keel-passcode"] = pass.trim();
    const saved: PlayNote[] = [];
    for (const n of incoming) {
      const res = await fetch("/api/playground/notes", { method: "POST", headers, body: JSON.stringify(n) });
      if (res.status === 503) { setLocalMode(true); break; }
      const data = await res.json().catch(() => ({})) as { note?: PlayNote };
      if (data.note) saved.push(data.note);
    }
    if (saved.length) setNotes((cur) => [...saved, ...cur]);
  }

  const timingCaption = timing.aged
    ? `${timing.aged} locks at least 12h old that hit 2x. Median ${hoursText(timing.medianAll)}. Chasing ${hoursText(timing.medianChase)}, the rest ${hoursText(timing.medianCalm)}.`
    : "No 2x locks old enough for the 12h peak split yet.";

  return (
    <div className="pg">
      <div className="page-h">
        <div className="sec-h">
          <h1>Lock playground</h1>
          <Link href="/review" className="chip">Back to review</Link>
        </div>
        <p className="dim">Every Conf80 lock, the path after it, and the labels from the lock study. Chasing means momentum at lock was 89 or higher. Holding up means about 30 minutes later market cap is still 0.9×, liquidity 0.8× and holders 0.95×. Everything else is Watching. These labels do not change scores.</p>
      </div>

      <div className="pg-views" role="tablist" aria-label="Playground view">
        <button type="button" role="tab" aria-selected={view === "board"} className={view === "board" ? "on" : ""} onClick={() => setView("board")}>Board</button>
        <button type="button" role="tab" aria-selected={view === "scenarios"} className={view === "scenarios" ? "on" : ""} onClick={() => setView("scenarios")}>Scenarios</button>
      </div>

      <section className="card pad pg-filters">
        <div className="pg-filter-row">
          <span>Result</span>
          {OUTCOMES.map((o) => <Chip key={o} on={filters.outcomes.includes(o)} onClick={() => set({ outcomes: toggle(filters.outcomes, o) })}>{OUTCOME_LABEL[o]}</Chip>)}
        </div>
        <div className="pg-filter-row">
          <span>Confidence</span>
          {CONFS.map((c) => <Chip key={c} on={filters.confs.includes(c)} onClick={() => set({ confs: toggle(filters.confs, c) })}>{CONF_LABEL[c]}</Chip>)}
        </div>
        <div className="pg-filter-row">
          <span>Lock MC</span>
          {BANDS.map((b) => <Chip key={b} on={filters.bands.includes(b)} onClick={() => set({ bands: toggle(filters.bands, b) })}>{BAND_LABEL[b]}</Chip>)}
        </div>
        <div className="pg-filter-row">
          <span>Migration</span>
          {MIGS.map((m) => <Chip key={m} on={filters.migs.includes(m)} onClick={() => set({ migs: toggle(filters.migs, m) })}>{m === "pre" ? "On curve at lock" : "After migration"}</Chip>)}
        </div>
        <div className="pg-filter-row">
          <span>Verdict</span>
          {VERDICTS.map((v) => <Chip key={v} on={filters.verdicts.includes(v)} onClick={() => set({ verdicts: toggle(filters.verdicts, v) })}>{VERDICT_LABEL[v]}</Chip>)}
        </div>
        <div className="pg-filter-row">
          <span>Peak</span>
          {PEAKS.map((p) => <Chip key={p} on={filters.peaks.includes(p)} onClick={() => set({ peaks: toggle(filters.peaks, p) })}>{PEAK_LABEL[p]}</Chip>)}
        </div>
        <div className="pg-filter-row pg-dates">
          <label>From <input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label>To <input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></label>
          <label className="pg-search">Symbol or mint <input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search" /></label>
          <Chip on={filters.hideLog} onClick={() => set({ hideLog: !filters.hideLog })}>Hide log-only</Chip>
          <Chip on={filters.hideRelock} onClick={() => set({ hideRelock: !filters.hideRelock })}>Hide re-locks</Chip>
          <Chip on={filters.hideSuspect} onClick={() => set({ hideSuspect: !filters.hideSuspect })}>Hide suspect peaks</Chip>
          <button type="button" className="chip" onClick={() => setFilters(OPEN_FILTERS)}>Reset</button>
        </div>
        <p className="dim">{rows.length} locks in view. Empty chips mean “all”. Dates are the lock day in IST. Medians below ignore suspect peaks, re-locks and entries above $600K.</p>
      </section>

      <section className="stats">
        <Stat label="In view" value={String(stats.n)} />
        <Stat label="Hit 2x" value={String(stats.win)} />
        <Stat label="Win rate" value={stats.winRate == null ? "—" : `${Math.round(stats.winRate * 100)}%`} />
        <Stat label="Median peak" value={xs(stats.medPeak)} />
        <Stat label="Median to peak" value={hoursText(stats.medHours)} />
        <Stat label="Chasing dead" value={stats.chasingDead == null ? "—" : `${Math.round(stats.chasingDead * 100)}%`} sub={`${stats.chasing} chasing`} />
        <Stat label="Holding up" value={String(stats.holding)} />
        <Stat label="Late 2x" value={String(stats.late)} sub={`${stats.fast} peaked < 1h`} />
        <Stat label="Suspect" value={String(stats.suspect)} sub="peak > 100x" />
      </section>

      {view === "scenarios" ? (
        <ScenarioBoard
          items={scenes}
          story={story}
          tokens={byMint}
          active={scene}
          open={open}
          onPick={setScene}
          onOpen={openToken}
          renderOpen={detail}
        />
      ) : (
        <>
          {late.length ? (
            <section className="pg-late">
              <div className="sec-h"><h2>Late runners</h2><span className="dim">Hit 2x and peaked 6h or later. These are easy to miss if you only watch the first hour.</span></div>
              <div className="pg-late-row">
                {late.map((t) => (
                  <button key={t.mint} type="button" className="card pg-late-card" onClick={() => { setOpen(t.mint); document.getElementById(`pg-${t.mint}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>
                    <b>{t.symbol}</b>
                    <strong>{xs(t.peakX)}</strong>
                    <span>{hoursText(t.hoursToPeak)} to peak · {VERDICT_LABEL[t.verdict]}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <div className="pg-charts">
            <PeakChart bins={bins} />
            <TimeChart bars={timing.bars} caption={timingCaption} />
            <OutcomeChart title="Outcome by lock MC" rows={byBand} />
            <OutcomeChart title="Outcome by verdict" rows={byVerdict} />
            <Scatter points={dots} />
          </div>

          <div className="pg-table" role="table" aria-label="Locks">
            <div className="pg-head" role="row">
              <Sort k="token" label="Token" sort={sort} setSort={setSort} />
              <Sort k="verdict" label="Verdict" sort={sort} setSort={setSort} />
              <Sort k="conf" label="Conf" sort={sort} setSort={setSort} />
              <Sort k="mig" label="Curve" sort={sort} setSort={setSort} />
              <Sort k="mc" label="Lock MC" sort={sort} setSort={setSort} />
              <Sort k="peak" label="Peak" sort={sort} setSort={setSort} />
              <Sort k="hours" label="To peak" sort={sort} setSort={setSort} />
              <Sort k="now" label="Now" sort={sort} setSort={setSort} />
              <Sort k="result" label="Result" sort={sort} setSort={setSort} />
              <span>Links</span>
            </div>
            {sorted.map((t) => (
              <article key={t.mint} id={`pg-${t.mint}`} className={open === t.mint ? "pg-item open" : "pg-item"}>
                <div className="pg-head pg-line" onClick={() => openToken(t.mint)}>
                  <span className="tok"><Avatar src={t.image} label={t.symbol} size={28} /><span><b>{t.symbol}</b>{t.logOnly ? <small>log only</small> : null}{t.suspect ? <small className="pg-suspect">suspect</small> : null}{(noteCount.get(t.mint) ?? 0) > 0 ? <small>{noteCount.get(t.mint)} notes</small> : null}</span><button type="button" className="pg-open" aria-expanded={open === t.mint} onClick={(e) => { e.stopPropagation(); openToken(t.mint); }}>{open === t.mint ? "Hide" : "Path"}</button></span>
                  <span className={`pg-v v-${t.verdict}`}>{VERDICT_LABEL[t.verdict]}</span>
                  <span className="num">{Math.round(t.conf)}</span>
                  <span>{t.mig === "pre" ? (t.migrated ? "migrated" : "on curve") : "post"}</span>
                  <span className="num">{usd(t.entry)}</span>
                  <span className="num">{xs(t.peakX)}{t.activity ? <small> awake</small> : null}</span>
                  <span className="num">{t.outcome === "win" ? hoursText(t.hoursToPeak) : "—"}</span>
                  <span className="num">{xs(t.nowX)}</span>
                  <span>{OUTCOME_LABEL[t.outcome]}</span>
                  <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><ExtLinks mint={t.mint} review={data.reviews[t.mint] as DeepnetsReview | undefined} /></span>
                </div>
                {open === t.mint ? detail(t) : null}
              </article>
            ))}
            {sorted.length === 0 ? <p className="empty">No locks match these filters.</p> : null}
          </div>
        </>
      )}

      <section className="card pad">
        <div className="sec-h">
          <h2>Playground notes</h2>
          <span className="pg-note-actions">
            <button type="button" className="chip" onClick={() => downloadNotes(notes)}>Export JSON</button>
            <label className="chip">Import JSON <input type="file" accept="application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importNotes(f); e.target.value = ""; }} /></label>
          </span>
        </div>
        <NotesPad
          title="Board"
          hint="Observations that are not about one token. Token notes live on the row. Both use the Keel notes table when the write passcode works."
          notes={notes}
          scope="board"
          mint={null}
          pass={pass}
          localMode={localMode}
          onPass={setPass}
          onLocalMode={() => setLocalMode(true)}
          onChange={setNotes}
        />
      </section>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat">
      <span className="stat-l">{label}</span>
      <span className="stat-v">{value}</span>
      {sub ? <span className="stat-s">{sub}</span> : null}
    </div>
  );
}

function Sort({ k, label, sort, setSort }: { k: string; label: string; sort: { key: string; dir: 1 | -1 }; setSort: (s: { key: string; dir: 1 | -1 }) => void }) {
  const on = sort.key === k;
  return (
    <button type="button" className={on ? "on" : ""} onClick={(e) => { e.stopPropagation(); setSort(on ? { key: k, dir: (sort.dir * -1) as 1 | -1 } : { key: k, dir: k === "token" || k === "verdict" ? 1 : -1 }); }}>
      {label} <i>{on ? (sort.dir === 1 ? "▲" : "▼") : "↕"}</i>
    </button>
  );
}
