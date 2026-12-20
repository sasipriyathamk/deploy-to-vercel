"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Activity, ArrowUpRight, ChevronDown, Diamond, Flame, Pause, Play,
  Radar as Scope, Search, ShieldAlert, Waves, Zap,
} from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { Board, Candidate, Kind, Signal } from "@/lib/diamond/types";
import { ago, deepnetsToken, gmgnToken, short, usd } from "@/lib/ui/format";
import s from "./Radar.module.css";

const groups = [
  ["Diamonds", "Candidates", Diamond, "#62e6ba"],
  ["Momentum", "Early breakouts", Zap, "#ffcd74"],
  ["Survival", "Migration & survival", Waves, "#72c5ff"],
  ["Revival", "Revival watch", Flame, "#ff976a"],
  ["Second wave", "Second waves", Activity, "#bcabff"],
  ["Distribution", "Distribution", ShieldAlert, "#ff8498"],
] as const;
type Group = typeof groups[number][0] | "All" | "Wallets" | "Social" | "Migration" | "Recovery";
const sorts = ["Opportunity", "Latest signal", "Lock time", "Latest MC", "Lock MC", "Since lock", "Peak MC", "Coverage", "Lock confidence", "Quote time"] as const;
const stamp = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms + 19800000).toISOString().slice(5,16).replace("T", " ") : "—";
};
const eligible = (mc: number) => mc >= 11000 && mc <= 600000;
const multiple = (v: number | null) => v == null || !Number.isFinite(v) ? "—" : v.toFixed(2) + "×";
const since = (iso: string, now: number) => ago(Date.parse(iso), now);
const matches = (kind: Kind, group: Group) => {
  if (group === "Diamonds") return kind !== "Distribution";
  if (group === "Survival") return kind === "Survival" || kind === "Migration";
  if (group === "Recovery") return kind === "Survival";
  return group === "All" || kind === group;
};

function isCandidate(row: Candidate, now: number) {
  if (row.stale || row.risks.length || row.coverage<60 || !eligible(row.first.mc)) return false;
  const kinds = new Set(row.signals.filter(t => t.kind !== "Distribution" && Date.parse(t.at) >= now - 86400000).map(t => t.kind));
  return kinds.size >= 2;
}

function useBoard(initial: Board) {
  const [data, setData] = useState(initial);
  const [live, setLive] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    let busy = false;
    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const res = await fetch("/api/diamond", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
        });
        if (!res.ok) throw new Error();
        const next: Board = await res.json();
        if (!Array.isArray(next.rows) || !Number.isFinite(Date.parse(next.updatedAt))) throw new Error();
        if (!controller.signal.aborted) {
          setData(next);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally { busy = false; }
    }
    const timer = window.setInterval(poll, 60000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [live]);
  return { data, live, setLive, error };
}

function Evidence({ row }: { row: Candidate }) {
  const last = row.latest;
  const metrics = [
    ["First lock", stamp(row.first.at)], ["Latest quote", stamp(last.at)], ["Quote source", last.source],
    ["Liquidity", usd(last.liq)], ["Holders", last.holders], ["Smart wallets", last.smart],
    ["Tracked wallets", last.wallets], ["Returning buyers", last.returning], ["Volume pace", multiple(last.pace ?? null)], ["5m volume", usd(last.volume5m)],
    ["5m trades", last.trades5m], ["Buy share", last.buyShare == null ? null : last.buyShare.toFixed(1) + "%"],
    ["Social posts", last.posts], ["Bundler share", last.bundler==null?null:(last.bundler*100).toFixed(1)+"%"], ["Insider share", last.insider==null?null:(last.insider*100).toFixed(1)+"%"], ["Dev holdings", last.dev==null?null:(last.dev*100).toFixed(1)+"%"], ["Top ten", last.top10==null?null:(last.top10*100).toFixed(1)+"%"],
  ];
  const events = [
    ...row.locks.map(lock => ({ ...lock, kind: "Lock", reason: "Confidence " + (lock.confidence ?? "—") + " · " + lock.source })),
    ...row.signals,
  ].sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  return <div className={s.detail}>
    <div className={s.head}>
      <h3>Evidence at last observation</h3>
      <div className={s.links}>
        <Link prefetch={false} href={`/tokens/${encodeURIComponent(row.mint)}`}>Token details <ArrowUpRight size={15}/></Link>
        <a href={gmgnToken(row.mint)} target="_blank" rel="noreferrer">GMGN ↗</a>
        <a href={deepnetsToken(row.mint)} target="_blank" rel="noreferrer">Deepnets ↗</a>
      </div>
    </div>
    <small>{row.mint}</small>
    <dl className={s.metrics}>
      {metrics.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}
    </dl>
    {last.social && <p>{last.social}</p>}
    <div className={s.tags}>
      {row.evidence.map((text,i) => <span key={i}>{text}</span>)}
      {row.risks.map((text,i) => <span key={i} className={s.risk}>{text}</span>)}
    </div>
    <h3>Locks and up to 24 latest catalysts</h3>
    <p className={s.hint}>Newest first · IST (MM-DD) · Peak, low and last multiples use each signal’s own market cap. A dash means no observation.</p>
    <ol className={s.timeline}>
      {events.map((ev,i) => <li key={i}>
        <time dateTime={ev.at}>{stamp(ev.at)}</time>
        <strong>{ev.kind}</strong><b>{usd(ev.mc)}</b>
        <span>{ev.reason}</span>
        {"peak" in ev && <small>{ev.recorded ? ev.prospective ? "Logged live · " : "Logged replay · " : "Replay · "}Peak {multiple(ev.peak)} · Low {multiple(ev.low)} · Last {multiple(ev.latest)}</small>}
      </li>)}
    </ol>
  </div>;
}

function Entry({ row, trigger, now }: { row: Candidate; trigger?: Signal; now: number }) {
  const { first, latest } = row;
  const ratio = latest.mc / first.mc;
  const [open, setOpen] = useState(false);
  return <article className={s.record}>
    <button className={s.line} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className={s.identity}>
        <Avatar label={row.symbol || row.mint} src={null} size={33}/>
        <span><strong>{row.symbol || short(row.mint)}</strong><small>{short(row.mint)}</small></span>
      </span>
      <span className={s.rating}>
        <b>{row.score}<small>/100</small></b>
        <small>{row.coverage}% inputs</small>
      </span>
      <span className={s.trigger}>
        <b>{trigger ? trigger.kind + " · " + since(trigger.at,now) + " ago" : "Monitoring"}</b>
        <span>{trigger?.reason ?? row.evidence[0] ?? "No catalyst recorded"}</span>
      </span>
      <span><b>{usd(first.mc)}</b><small>Lock · {since(first.at,now)}</small></span>
      <span><b>{usd(latest.mc)}</b><small className={ratio >= 1 ? s.gain : s.loss}>{multiple(ratio)} lock</small></span>
      <span><b>{usd(row.peakMc)}</b><small>{multiple(row.peakMc / first.mc)} peak</small></span>
      <span><b>{first.confidence ?? "—"} → {latest.confidence ?? "—"}</b><small>Confidence</small></span>
      <span className={s.status}>
        <b className={row.risks.length ? s.loss : row.stale ? s.amber : s.neutral}>
          {row.risks.length ? row.risks.length + " flagged" : row.stale ? "Stale" : "No listed flags"}
        </b>
        <small>{row.stale ? "Stale · " : "Quote · "}{since(latest.at,now)}</small>
      </span>
      <ChevronDown aria-hidden size={17}/>
    </button>
    {open && <Evidence row={row}/>}
  </article>;
}

export default function Radar({ initial }: { initial: Board }) {
  const { data, live, setLive, error } = useBoard(initial);
  const now = Date.parse(data.updatedAt);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<Group>("All");
  const [scope, setScope] = useState("eligible");
  const [state, setState] = useState("any");
  const [sort, setSort] = useState<string>(sorts[0]);
  const [ascending, setAscending] = useState(false);
  const [limit, setLimit] = useState(30);

  const { counts, rows, total } = useMemo(() => {
    const q = query.toLowerCase().trim();
    const base = data.rows.filter(row => {
      if (q && !row.symbol.toLowerCase().includes(q) && !row.mint.toLowerCase().includes(q)) return false;
      if (scope !== "all" && !eligible(row.first.mc)) return false;
      if (scope === "low" && row.first.mc >= 25000) return false;
      if (scope === "mid" && (row.first.mc < 25000 || row.first.mc >= 50000)) return false;
      if (scope === "high" && row.first.mc < 50000) return false;
      if (state === "fresh") return !row.stale;
      if (state === "stale") return row.stale;
      if (state === "risk") return row.risks.length > 0;
      if (state === "dead") return row.latest.mc < 5000;
      return true;
    });
    const hit = (r: Candidate, g: Group) => g === "All" || (g === "Diamonds" ?
      isCandidate(r, now) : r.signals.some(t => matches(t.kind, g)));
    const counts = groups.map(([g]) => base.filter(r => hit(r,g)).length);
    const rows = base.filter(r => hit(r,group)).map(r => {
      const trigger = r.signals.find(t => matches(t.kind,group));
      const key = [
        r.score, trigger && Date.parse(trigger.at), Date.parse(r.first.at), r.latest.mc, r.first.mc,
        r.latest.mc / r.first.mc, r.peakMc, r.coverage, r.first.confidence, Date.parse(r.latest.at),
      ][sorts.findIndex(label => label === sort)];
      return { r, trigger, key };
    }).sort((a,b) => {
      if (a.key == null || b.key == null) return Number(a.key == null) - Number(b.key == null);
      return (a.key - b.key) * (ascending ? 1 : -1) || Date.parse(b.r.latest.at) - Date.parse(a.r.latest.at);
    });
    return { counts, rows, total: base.length };
  }, [data, now, query, scope, state, group, sort, ascending]);

  const observed = rows.flatMap(({r, trigger}) =>
    eligible(r.first.mc) && trigger?.peak != null && eligible(trigger.mc) ? [trigger] : []);
  function choose(g: Group) {
    setGroup(g);
    setLimit(30);
  }
  function clear() {
    choose("All");
    setQuery("");
    setScope("eligible");
    setState("any");
    setSort(sorts[0]);
    setAscending(false);
  }

  return <section className={s.radar} aria-label="Diamond Radar">
    <header className={s.head}>
      <div className={s.brand}>
        <Scope size={38} strokeWidth={1.6} aria-hidden/>
        <div>
          <h1>Diamond Radar</h1>
          <p>Locked tokens · {stamp(data.updatedAt)} IST · {data.rows.length} mints (up to 600)</p>
        </div>
      </div>
      <div className={s.actions}>
        <div className={s.links}><Link href="/diamond/study" prefetch={false}>Forward study <ArrowUpRight size={15}/></Link></div>
        <button aria-pressed={live} aria-label="Auto-refresh every 60 seconds" onClick={() => setLive(!live)}>
          {live ? <><Pause size={14}/> Auto · 60s</> : <><Play size={14}/> Resume</>}
        </button>
      </div>
    </header>

    {(error || data.warning) && <p className={s.warning} role="status">
      {error ? "Refresh failed. Showing the last saved board." : data.warning}
    </p>}

    <div className={s.tabs} role="group" aria-label="Catalyst filters">
      {groups.map(([g, name, Icon, color], i) =>
        <button key={g} style={{"--ink":color} as CSSProperties} aria-pressed={group === g} onClick={() => choose(group === g ? "All" : g)}>
          <span><Icon size={16} aria-hidden/>{name}</span>
          <b>{counts[i]}</b>
        </button>)}
    </div>
    <div className={s.tools}>
      <label className={s.search}>
        <Search size={16} aria-hidden/>
        <input type="search" placeholder="Symbol or mint" aria-label="Symbol or mint" value={query} onChange={e => {setQuery(e.target.value);setLimit(30);}}/>
      </label>
      <select aria-label="Catalyst" value={group} onChange={e => choose(e.target.value as Group)}>
        <option value="All">All signals ({total})</option>
        {groups.map(([g,name]) => <option key={g} value={g}>{name}</option>)}
        <option value="Migration">Migration only</option><option value="Recovery">Survival only</option>
        <option value="Wallets">Tracked wallets</option><option value="Social">Social</option>
      </select>
      <select aria-label="First lock market cap" value={scope} onChange={e => {setScope(e.target.value);setLimit(30);}}>
        <option value="eligible">Lock $11K–600K</option>
        <option value="low">$11K to &lt;$25K</option>
        <option value="mid">$25K to &lt;$50K</option>
        <option value="high">$50K–600K</option>
        <option value="all">Include log-only</option>
      </select>
      <select aria-label="Quote and risk" value={state} onChange={e => {setState(e.target.value);setLimit(30);}}>
        <option value="any">Any status</option>
        <option value="fresh">Fresh quotes</option><option value="stale">Stale quotes</option>
        <option value="risk">Flagged</option><option value="dead">Below $5K</option>
      </select>
      <select aria-label="Sort by" value={sort} onChange={e => setSort(e.target.value)}>
        {sorts.map(v => <option key={v}>{v}</option>)}
      </select>
      <button aria-label={ascending ? "Sort descending" : "Sort ascending"} onClick={() => setAscending(!ascending)}>{ascending ? "↑" : "↓"}</button>
      <button onClick={clear}>Reset</button>
    </div>
    <div className={s.meta}>
      <span role="status">Showing {Math.min(limit,rows.length)} of {rows.length} mints</span>
      <span>Observed peaks from latest matching signal · {observed.length} with follow-up
        {[1.3,2,5].map(x => <b key={x}> · {x}× {observed.filter(t => t.peak! >= x).length}</b>)}
      </span>
    </div>
    <div className={s.grid}>
      <div className={s.labels} aria-hidden="true">
        <span>Token</span><span>Opportunity</span><span>Why it appeared</span>
        <span>First lock</span><span>Latest MC</span><span>Peak MC</span><span>Lock → last</span><span>Risk / age</span>
      </div>
      {rows.slice(0,limit).map(({r,trigger}) => <Entry key={r.mint} row={r} trigger={trigger} now={now}/>)}
      {!rows.length && <div className={s.empty}>
        <h2>{data.rows.length ? "No matching tokens" : "No stored observations available"}</h2>
        {data.rows.length ? <button onClick={clear}>Clear filters</button> : <p>Refresh the board after the next capture.</p>}
      </div>}
    </div>
    {rows.length > limit && <button onClick={() => setLimit(limit+30)}>Show {Math.min(30,rows.length-limit)} more</button>}
    <details className={s.guide}>
      <summary>How to read the radar</summary>
      <p>Counts overlap. Candidates require a fresh quote, no recorded risk flags, at least 60% input coverage and two distinct positive signal types in 24 hours. The other groups include past signals among each mint’s 24 latest events. Quote age is measured at the displayed board time.</p>
      <p>Opportunity ranks research leads using recent catalysts, liquidity, trading activity and holder growth. Inputs show evidence coverage. Neither a high rank nor an absence of flags establishes safety.</p>
      <p>Observed peaks count one latest matching signal per mint with a later quote. Both first lock and signal must be $11K–$600K. Results use sampled market caps with varying follow-up, before trading costs.</p>
    </details>
  </section>;
}
