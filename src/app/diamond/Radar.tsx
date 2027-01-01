"use client";

import { CodexLink } from "@/components/ui/codex-link";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Activity, ArrowUpRight, ChevronDown, Diamond, Flame, Pause, Play,
  Radar as Scope, Search, ShieldAlert, Waves, Zap,
} from "lucide-react";
import { ResearchEvidenceCard } from "@/components/ui/research-evidence";
import { Avatar } from "@/components/ui/avatar";
import type { ResearchEvidence } from "@/lib/research/types";
import type { Board, Candidate, Kind, Signal } from "@/lib/diamond/types";
import { ago, gmgnToken, short, usd } from "@/lib/ui/format";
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
const sorts = ["Opportunity", "Latest signal", "Lock time", "Latest MC", "Lock MC", "Since lock", "Peak MC", "Coverage", "Lock confidence", "Quote time", "Price", "Liquidity", "5m volume", "5m trades", "Buy share", "Holders", "Smart wallets", "Tracked wallets", "Peak multiple", "Drawdown", "Current confidence"] as const;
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
  if (row.stale || now-Date.parse(row.latest.at)>900000 || row.risks.length || row.coverage<60 || !eligible(row.first.mc)) return false;
  const kinds = new Set(row.signals.filter(t => t.kind !== "Distribution" && Date.parse(t.at) >= now - 86400000).map(t => t.kind));
  return kinds.size >= 2;
}

function useBoard(initial: Board) {
  const [data, setData] = useState(initial);
  const [live, setLive] = useState(true);
  const [error, setError] = useState(false);
  const etag=useRef<string|null>(null);
  const refresh=useRef<()=>void>(()=>{});
  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    let busy = false;
    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const res = await fetch("/api/diamond", {
          cache: "no-cache", headers:etag.current?{"If-None-Match":etag.current}:{}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
        });
        if(res.status===304){setError(false);return;}
        if (!res.ok) throw new Error();
        const next: Board = await res.json();
        if (!Array.isArray(next.rows) || !Number.isFinite(Date.parse(next.updatedAt))) throw new Error();
        if (!controller.signal.aborted) {
          etag.current=res.headers.get("etag");
          setData(next);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally { busy = false; }
    }
    refresh.current=poll;
    void poll();
    const timer = window.setInterval(poll, 30000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      refresh.current=()=>{};
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [live]);
  return { data, live, setLive, error, refresh:()=>refresh.current() };
}

function Evidence({ row }: { row: Candidate }) {
  const last = row.latest;
  const md=row.metadata;
  const pct=(v:number|null|undefined)=>v==null?null:(v*100).toFixed(1)+"%";
  const metrics = [
    ["First lock", stamp(row.first.at)], ["Latest quote", stamp(last.at)], ["Quote source", last.source],
    ["Price USD", last.price==null?null:"$"+last.price.toPrecision(6)], ["Liquidity", last.liq==null?null:usd(last.liq)], ["DEX",md?.dex], ["Current confidence (last evaluation)",md?.confidence], ["Evaluation timestamp",md?.confidenceAt?stamp(md.confidenceAt):null], ["Holder data timestamp",md?.holderAt?stamp(md.holderAt):null], ["Holders", md?.holders], ["Smart wallets", last.smart ?? md?.smart],
    ["Tracked wallets", last.wallets], ["Returning buyers", last.returning], ["Volume pace", multiple(last.pace ?? null)], ["5m volume", usd(last.volume5m)],
    ["5m trades", last.trades5m], ["Buy share", last.buyShare == null ? null : last.buyShare.toFixed(1) + "%"],
    ["Social posts", last.posts], ["Bundler share", pct(last.bundler??md?.bundler)], ["GMGN insider (composite)", pct(md?.insider)], ["Dev holdings",pct(last.dev??md?.dev)], ["GMGN top ten",pct(md?.top10)],
  ];
  const events = [
    ...row.locks.map(lock => ({ ...lock, kind: "Lock", reason: "Confidence " + (lock.confidence ?? "—") + " · " + lock.source })),
    ...row.signals,
  ].sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  return <div className={s.detail}>
    <div className={s.head}>
      <h3>Market and last-known evidence</h3>
      <div className={s.links}>
        <Link prefetch={false} href={`/tokens/${encodeURIComponent(row.mint)}`}>Token details <ArrowUpRight size={15}/></Link>
        <CodexLink mint={row.mint}/><a href={gmgnToken(row.mint)} target="_blank" rel="noreferrer">GMGN ↗</a>
        {md?.website&&<a href={md.website} target="_blank" rel="noreferrer">Website ↗</a>}
        {md?.twitter&&<a href={md.twitter} target="_blank" rel="noreferrer">X ↗</a>}
        {md?.telegram&&<a href={md.telegram} target="_blank" rel="noreferrer">Telegram ↗</a>}
      </div>
    </div>
    <small>{row.mint}</small><p className={s.hint}>Holder and confidence observations have their own timestamps; older values are not used as fresh scoring inputs.</p>
    <dl className={s.metrics}>
      {metrics.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "Not observed"}</dd></div>)}
    </dl>
    {(last.social||md?.social) && <p>{last.social||md?.social}{md?.socialAt&&" · Observed "+stamp(md.socialAt)}</p>}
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

function Entry({ row, trigger, now, version, research }: { row: Candidate; trigger?: Signal; now: number; version:string; research?:ResearchEvidence }) {
  const { first, latest } = row;
  const ratio = latest.mc / first.mc;
  const [open, setOpen] = useState(false);
  const [detail,setDetail]=useState<Candidate|null>(null);
  const [detailError,setDetailError]=useState(false);
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();
    fetch("/api/diamond?mint="+encodeURIComponent(row.mint),{signal:c.signal,cache:"no-cache"}).then(async r=>{
      if(!r.ok)throw new Error("evidence");
      const d=await r.json();
      if(!c.signal.aborted){setDetail(d.row);setDetailError(false);}
    }).catch(()=>{if(!c.signal.aborted)setDetailError(true);});
    return()=>c.abort();
  },[open,row.mint,version]);
  return <article className={s.record}>
    <button className={s.line} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className={s.identity}>
        <Avatar label={row.symbol || row.mint} src={row.metadata?.image??null} key={row.metadata?.image??row.mint} size={33}/>
        <span><strong>{row.symbol || short(row.mint)}</strong><small title={row.metadata?.name??row.mint}>{row.metadata?.name&&row.metadata.name!==row.symbol?row.metadata.name:short(row.mint)}</small></span>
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
      <span><b>{usd(latest.mc)}</b><small className={ratio >= 1 ? s.gain : s.loss}>{multiple(ratio)} lock</small><small>{latest.price==null?"Price unavailable":"$"+latest.price.toPrecision(4)}</small></span>
      <span><b>{usd(row.peakMc)}</b><small>{multiple(row.peakMc / first.mc)} peak</small><small>{((1-latest.mc/row.peakMc)*100).toFixed(1)}% off peak</small></span>
      <span><b>{first.confidence ?? "—"} → {latest.confidence ?? row.metadata?.confidence ?? "—"}</b><small>Lock → last known</small></span>
      <span className={s.status}>
        <b className={row.risks.length ? s.loss : row.stale ? s.amber : s.neutral}>
          {row.risks.length ? row.risks.length + " flagged" : row.stale || now-Date.parse(latest.at)>900000 ? "Stale" : "No listed flags"}
        </b>
        <small>{row.stale || now-Date.parse(latest.at)>900000 ? "Stale · " : "Quote · "}{since(latest.at,now)}</small>
      </span>
      <ChevronDown aria-hidden size={17}/>
    </button>
    {open && (detail ? <><Evidence row={detail}/>{research&&<ResearchEvidenceCard row={research}/>}{detailError&&<p className={s.warning}>Evidence refresh failed; showing last loaded detail.</p>}</> : <p className={s.detail} role="status">{detailError?"Evidence unavailable. Close and reopen to retry.":"Loading evidence…"}</p>)}
  </article>;
}

export default function Radar({ initial }: { initial: Board }) {
  const { data, live, setLive, error, refresh } = useBoard(initial);
  const [clock,setClock]=useState(Date.parse(initial.updatedAt));
  useEffect(()=>{setClock(Date.now());const t=setInterval(()=>setClock(Date.now()),15000);return()=>clearInterval(t);},[]);
  const now = Math.max(clock,Date.parse(data.updatedAt));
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
      if (q && !row.symbol.toLowerCase().includes(q) && !row.metadata?.name?.toLowerCase().includes(q) && !row.mint.toLowerCase().includes(q)) return false;
      if (scope !== "all" && !eligible(row.first.mc)) return false;
      if (scope === "low" && row.first.mc >= 25000) return false;
      if (scope === "mid" && (row.first.mc < 25000 || row.first.mc >= 50000)) return false;
      if (scope === "high" && row.first.mc < 50000) return false;
      if (state === "fresh") return !row.stale && now-Date.parse(row.latest.at)<=900000;
      if (state === "stale") return row.stale || now-Date.parse(row.latest.at)>900000;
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
        r.latest.mc / r.first.mc, r.peakMc, r.coverage, r.first.confidence, Date.parse(r.latest.at),r.latest.price,r.latest.liq,r.latest.volume5m,r.latest.trades5m,r.latest.buyShare,
        r.metadata?.holders,r.latest.smart??r.metadata?.smart,r.latest.wallets,r.peakMc/r.first.mc,
        (1-r.latest.mc/r.peakMc)*100,r.latest.confidence??r.metadata?.confidence,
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

  const [researchScope,setResearchScope]=useState("nonlocked");
  const researchMap=useMemo(()=>new Map((data.research??[]).map(r=>[r.mint,r])),[data.research]);
  const watch=(data.research??[]).filter(r=>researchScope==="all"||(researchScope==="locked"?r.locked:!r.locked));
  const [showResearch,setShowResearch]=useState(false);
  const [researchSort,setResearchSort]=useState("newest");
  const [researchAi,setResearchAi]=useState("all");
  const reviewed=watch.filter(r=>r.ai?.result);
  const enrolled=data.research??[];
  const received=enrolled.filter(r=>r.fomoAt);
  const older6h=received.filter(r=>now-Date.parse(r.fomoAt!)>6*3600000).length;
  const errors=enrolled.filter(r=>r.ai?.status==="invalid_output").length;
  const boardDelayed=now-Date.parse(data.updatedAt)>120_000;
  const aiFiltered=watch.filter(r=>researchAi==="all" || (researchAi==="pending"?!r.ai?.result:r.ai?.result?.classification===researchAi));
  const sortedWatch=[...aiFiltered].sort((a,b)=>researchSort==="mc"?(b.mc??-1)-(a.mc??-1):researchSort==="theses"?(b.theses??-1)-(a.theses??-1):researchSort==="peak"?((b.peak??0)/(b.referenceMc||1))-((a.peak??0)/(a.referenceMc||1)):b.enrolledAt.localeCompare(a.enrolledAt));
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
        <button aria-pressed={live} aria-label="Auto-refresh every 30 seconds" onClick={() => setLive(!live)}>
          {live ? <><Pause size={14}/> Auto · 30s</> : <><Play size={14}/> Resume</>}
        </button>
        <button onClick={refresh} disabled={!live}>Refresh</button>
      </div>
    </header>

    {(error || data.warning || boardDelayed) && <p className={s.warning} role="status">
      {error ? "Refresh failed. Showing the last saved board." : data.warning ?? "Cached board is delayed; quotes retain their own timestamps."}
    </p>}

    <section className="card pad" style={{overflowWrap:"anywhere"}}>
      <div className={s.head}><h2>Research watch · {watch.length} in selected cohort</h2><button onClick={()=>setShowResearch(v=>!v)}>{showResearch?"Hide":"Show"} research watch</button></div>
      <p className={s.hint}>Separate from locked Radar scores and study outcomes. FOMO queue every five minutes; freshness varies by token. {data.researchUnavailable?"Research data unavailable.":""}</p>
      <p>{received.length} / {enrolled.length} retained enrollments with FOMO receipts · {older6h} receipts older than 6h · {enrolled.filter(r=>r.ai?.result).length} / {enrolled.length} AI-reviewed overall · {errors} latest AI attempts invalid.</p>
      <p>{reviewed.length} / {watch.length} AI-reviewed in selected cohort. Counts are from the board snapshot, not provider totals.</p>
      {showResearch&&<><select aria-label="Research cohort" value={researchScope} onChange={e=>setResearchScope(e.target.value)}><option value="nonlocked">Non-locked</option><option value="locked">Locked</option><option value="all">All enrolled</option></select><select aria-label="Sort research watch" value={researchSort} onChange={e=>setResearchSort(e.target.value)}><option value="newest">Newest</option><option value="mc">Market cap</option><option value="theses">Theses</option><option value="peak">Sampled peak / reference</option></select><select aria-label="AI research classification" value={researchAi} onChange={e=>setResearchAi(e.target.value)}><option value="all">All AI reviews</option><option value="catalyst_to_verify">Catalyst to verify</option><option value="risk_to_verify">Risk to verify</option><option value="mixed">Mixed</option><option value="insufficient_evidence">Insufficient evidence</option><option value="pending">Not reviewed</option></select>
      {sortedWatch.slice(0,100).map(r=><details key={r.mint} style={{marginTop:10}}><summary><Avatar src={r.image} label={r.symbol} size={25}/> {r.symbol} · {usd(r.mc)} · conf {r.referenceConfidence??"—"} · theses {r.theses??"—"} · {r.status}{r.ai?.result? " · AI: "+r.ai.result.classification.replaceAll("_"," "):""}</summary><Link href={"/tokens/"+encodeURIComponent(r.mint)}>Token details</Link><ResearchEvidenceCard row={r}/></details>)}
      <p className={s.hint}>Showing {Math.min(sortedWatch.length,100)} of {sortedWatch.length} retained records in selected cohort.</p></>}
    </section>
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
        <input type="search" placeholder="Token name, symbol or mint" aria-label="Symbol or mint" value={query} onChange={e => {setQuery(e.target.value);setLimit(30);}}/>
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
      <div className={s.labels}>
        <span>Token</span>
        {([["Opportunity","Opportunity"],["Why it appeared","Latest signal"],["First lock","Lock MC"],["Latest MC","Latest MC"],["Peak MC","Peak MC"],["Lock → last","Lock confidence"],["Risk / age","Quote time"]] as const).map(([label,key])=><button key={key} onClick={()=>{if(sort===key)setAscending(!ascending);else{setSort(key);setAscending(false);}}}>{label}{sort===key?(ascending?" ↑":" ↓"):""}</button>)}
      </div>
      {rows.slice(0,limit).map(({r,trigger}) => <Entry key={r.mint} row={r} trigger={trigger} now={now} version={data.updatedAt} research={researchMap.get(r.mint)}/>)}
      {!rows.length && <div className={s.empty}>
        <h2>{data.rows.length ? "No matching tokens" : "No stored observations available"}</h2>
        {data.rows.length ? <button onClick={clear}>Clear filters</button> : <p>Refresh the board after the next capture.</p>}
      </div>}
    </div>
    {rows.length > limit && <button onClick={() => setLimit(limit+30)}>Show {Math.min(30,rows.length-limit)} more</button>}
    <details className={s.guide}>
      <summary>How to read the radar</summary>
      <p>Counts overlap. Candidates require a fresh quote, no recorded risk flags, at least 60% input coverage and two distinct positive signal types in 24 hours. The other groups include past signals among each mint’s 24 latest events. Quote age is measured against the current time. Full historical timelines load when expanded.</p>
      <p>Opportunity ranks research leads using recent catalysts, liquidity, trading activity and holder growth. Inputs show evidence coverage. Neither a high rank nor an absence of flags establishes safety.</p>
      <p>Observed peaks count one latest matching signal per mint with a later quote. Both first lock and signal must be $11K–$600K. Results use sampled market caps with varying follow-up, before trading costs.</p>
    </details>
  </section>;
}
