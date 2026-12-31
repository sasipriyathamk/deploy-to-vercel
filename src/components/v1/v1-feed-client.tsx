"use client";
import { CodexLink } from "@/components/ui/codex-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {isSolanaAddress} from "@/lib/logic/address";
import {legacySelectedBuyerLabel} from "@/lib/ui/legacy-feed-scope";
import { ago, usd, xs, istTime, istDateTime } from "@/lib/ui/format";
import type {V1PublicFeedResponse as V1FeedResponse,V1PublicTokenCard as V1TokenCard,HistoricalFilter,PublicObservationFilter} from "@/lib/v1/public-observations";
import {LABELS} from "@/lib/ui/observation-labels";

const POLL_MS = 15_000;

type Tab = "active" | "locked" | "intel" | "below5k";
const TABS: { id: Tab; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "locked", label: "Locked" },
  { id: "intel", label: "Intel" },
  { id: "below5k", label: "Below $5K" },
];
const VERDICTS:HistoricalFilter[]=["all","STRONG","not_recorded","unavailable"];
const historicalLabel=(v:HistoricalFilter)=>v==="all"?"All archive states":v==="STRONG"?"Historical STRONG":v==="not_recorded"?"No archive record":"Archive unavailable";
const recordLabel=(t:V1TokenCard)=>t.historicalVerdict.state==="recorded"?"Historical STRONG":historicalLabel(t.historicalVerdict.state);
const conditionLabel=(t:V1TokenCard)=>t.observation?.label??"Unavailable";

const na = "N/A";
const ageLabel = (t: V1TokenCard) => (t.trueAge.label && t.trueAge.label !== "Unknown" ? t.trueAge.label : na);
const mult = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? na : xs(v));
const money = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? na : usd(v));
const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? na : String(Math.round(v)));

function multTone(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "v1-x-na";
  if (v >= 2) return "v1-x-up2";
  if (v > 1.0005) return "v1-x-up";
  if (v < 0.5) return "v1-x-dead";
  if (v < 0.9995) return "v1-x-down";
  return "";
}

function basisLabel(t: V1TokenCard): string {
  if (t.basis === "lock" || t.lock) return "Lock";
  if (t.basis === "intel" || t.intel) return "Intel";
  if (t.basis === "seen") return "Seen";
  return na;
}

function entryMc(t: V1TokenCard): number | null {
  return t.baseMcap ?? t.lock?.entry ?? t.intel?.entry ?? null;
}

function sourceLabel(t: V1TokenCard): string {return legacySelectedBuyerLabel(t);}

function TokenAvatar({ t }: { t: V1TokenCard }) {
  const [broken, setBroken] = useState(false);
  if (t.image && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="v1-avatar" src={t.image} alt="" loading="lazy" onError={() => setBroken(true)} />;
  }
  return (
    <span className="v1-avatar v1-avatar-fallback" aria-hidden="true">
      {(t.symbol || "?").replace(/^\$/, "").slice(0, 2).toUpperCase()}
    </span>
  );
}

function CopyMint({ mint }: { mint: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="v1-chip-btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(mint);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          /* clipboard unavailable */
        }
      }}
      aria-label="Copy mint address"
    >
      <span className="v1-mono">{mint.slice(0, 4)}…{mint.slice(-4)}</span>
      <span className="v1-chip-btn-act">{done ? "Copied" : "Copy"}</span>
    </button>
  );
}

function Stat({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <div className="v1-stat">
      <div className="v1-stat-k">{k}</div>
      <div className={"v1-stat-v " + (tone ?? "") + (v === na ? " v1-na" : "")}>{v}</div>
    </div>
  );
}

function TokenCardV1({t,now}:{t:V1TokenCard;now:number}){
 const [open,setOpen]=useState(false),o=t.observation;
 return <article className={"v1-card"+(open?" v1-card-open":"")}>
  <div className="v1-card-top"><Link prefetch={false} href={"/tokens/"+t.mint} className="v1-id"><TokenAvatar t={t}/><span className="v1-id-text"><span className="v1-sym-row"><span className="v1-sym">{t.symbol}</span>{t.lock&&<span className="v1-tag v1-tag-lock">Legacy lock</span>}</span><span className="v1-sub">Keel observation · {conditionLabel(t)}</span></span></Link><span className="v1-muted">{recordLabel(t)}{t.historicalVerdict.at?" · "+istDateTime(t.historicalVerdict.at)+" IST":""}</span></div>
  <p className="v1-headline">{o?.reason??"Direct evidence read unavailable; current condition unknown."}</p>
  <div className="v1-stats" role="list"><Stat k="Pipzo stored cap" v={money(t.mcap)}/><Stat k="Legacy basis" v={money(entryMc(t))}/><Stat k="Direct observed cap" v={money(o?.quote?.mc)}/><Stat k="Direct liquidity" v={money(o?.quote?.liq)}/><Stat k="Buyer receipts" v={sourceLabel(t)}/></div>
  <p className="v1-muted">{o?.quote?`${o.quote.source} · ${o.quote.dex} · observed ${istDateTime(o.quote.observed)} IST · received ${istDateTime(o.quote.received)} IST` : "Direct source/time unavailable"} · {o?.evidence??"unknown"}. Stored legacy gain, running and wave unverified.</p>
  <div className="v1-card-foot"><button type="button" className="v1-expand" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?"Hide details":"Details"}</button><Link prefetch={false} href={"/v1/"+t.mint} className="v1-open">V1 archive →</Link></div>
  {open&&<div className="v1-drawer"><div className="v1-factors"><Stat k="Confidence" v={num(t.confidence)}/><Stat k="Reported token age" v={ageLabel(t)}/><Stat k="Holders" v={num(t.holders)}/><Stat k="Sample peak cap" v={money(o?.sampledPeak)}/></div><p className="v1-muted">{o?.comparisonIssue??"Only direct comparable receipts support this observed condition; no live forecast."}</p><p className="v1-muted">Reported dev context: {t.dev.summary||"Unknown"}</p>{t.thesis&&<p className="v1-muted">Stored qualitative thesis ({istDateTime(t.thesis.createdAt)} IST): {t.thesis.reasoning}</p>}<CopyMint mint={t.mint}/></div>}
 </article>
}

export function V1FeedClient({ initial }: { initial: V1FeedResponse }) {
  const [feed, setFeed] = useState<V1FeedResponse>(initial);
  const [tab, setTab] = useState<Tab>(initial.tab);
  const [verdict, setVerdict] = useState<HistoricalFilter>("all");
  const [phase, setPhase] = useState<PublicObservationFilter>("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [polling, setPolling] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number>(initial.generatedAt);
  const [now, setNow] = useState<number>(initial.generatedAt);
  const firstRef = useRef(true);
  const reqRef = useRef(0);

  const fetchFeed = useCallback(
    async (silent = false) => {
      const req = ++reqRef.current;
      if (!silent) setLoading(true);
      try {
        const sp = new URLSearchParams({ tab, historical:verdict, observation:phase });
        if (q.trim()) sp.set("q", q.trim());
        const res = await fetch("/api/v1/feed?" + sp.toString(), { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const json = (await res.json()) as V1FeedResponse;
        if (req !== reqRef.current) return;
        setFeed(json);
        setUpdatedAt(json.generatedAt);
        setError(null);
      } catch {
        if (req === reqRef.current) setError("Couldn't refresh the feed. Showing the last loaded data.");
      } finally {
        if (!silent && req === reqRef.current) setLoading(false);
      }
    },
    [tab, verdict, phase, q],
  );

  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    const id = setTimeout(() => void fetchFeed(false), 180);
    return () => clearTimeout(id);
  }, [fetchFeed]);

  useEffect(() => {
    if (!polling) return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void fetchFeed(true);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [polling, fetchFeed]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    setNow(Date.now());
    return () => clearInterval(id);
  }, []);

  const s = feed.stats;
  const tabLabel = TABS.find((t) => t.id === tab)?.label ?? "Active";
  const filtersOn = verdict !== "all" || phase !== "all" || q.trim() !== "";

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-header">
          <div className="v1-brand">
            <h1>
              Pipzo <span className="v1-badge-v1">V1</span>
            </h1>
            <p className="v1-brand-sub">Direct evidence · Historical records · Reported age/dev</p>
          </div>
          <div className="v1-nav">
            <button
              type="button"
              className={"v1-live " + (polling ? "v1-live-on" : "")}
              onClick={() => setPolling((p) => !p)}
              aria-pressed={polling}
              title={polling ? "Live refresh every 15s. Tap to pause." : "Live refresh paused. Tap to resume."}
            >
              <span className="v1-dot" aria-hidden="true" />
              {polling ? "Live" : "Paused"}
            </button>
            <button type="button" className="v1-icon-btn" onClick={() => void fetchFeed(false)} aria-label="Refresh" disabled={loading}>
              <svg className={loading ? "v1-spin" : ""} width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
            <Link href="/v1/strong" className="v1-btn v1-btn-ghost">STRONG log</Link>
            <Link href="/v01" className="v1-btn v1-btn-ghost">V0.1</Link>
          </div>
        </header>

        <p className="v1-muted">{feed.scope?`Dashboard totals cover ${feed.scope.sampled} newest selected-wallet records (cap ${feed.scope.cap}${feed.scope.capped?", older records excluded":""}) · as of ${istTime(feed.scope.asOf)} IST.`:"Dashboard scope unavailable."} Historical archive counts use only the evaluated subset below.</p>
        <section className="v1-kpis" aria-label="Pipzo V1 summary">
          <div className="v1-kpi">
            <div className="v1-kpi-k">Locked</div>
            <div className="v1-kpi-v">{s.lockedCount}</div>
            <div className="v1-kpi-s">Stored legacy locks in sample</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Direct recent</div>
            <div className="v1-kpi-v">{feed.directRecent}</div>
            <div className="v1-kpi-s">Within evaluated sample</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Historical STRONG</div>
            <div className="v1-kpi-v">{feed.historicalCounts.STRONG}</div>
            <div className="v1-kpi-s">of evaluated {tabLabel} sample</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Evaluated</div>
            <div className="v1-kpi-v">{feed.evaluation.evaluated}</div>
            <div className="v1-kpi-s">Bounded observation reads</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Archive unavailable</div>
            <div className="v1-kpi-v">{feed.historicalCounts.unavailable}</div>
            <div className="v1-kpi-s">No verdict inferred</div>
          </div>
        </section>

        <div className="v1-stick">
          <div className="v1-tabs" role="tablist" aria-label="Token lists">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={"v1-tab " + (tab === t.id ? "v1-tab-active" : "")}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="v1-controls">
          <div className="v1-pills" role="group" aria-label="Historical engine record filter">
            {VERDICTS.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={verdict === v}
                className={"v1-pill " + (verdict === v ? "v1-pill-active" : "")}
                onClick={() => setVerdict(v)}
              >
                {historicalLabel(v)}
                {v !== "all" ? <span className="v1-pill-n">{feed.historicalCounts[v]}</span> : null}
              </button>
            ))}
          </div>
          <div className="v1-tools">
            <select
              className="v1-select"
              aria-label="Observed condition" value={phase} onChange={e=>setPhase(e.target.value as PublicObservationFilter)}>
              <option value="all">All observed conditions</option>{[...LABELS,"Unavailable"].map(x=><option key={x} value={x}>{x}</option>)}
            </select>
            <label className="v1-search">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                className="v1-input"
                placeholder="Search within sample"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Search within sample"
              />
            </label>
            <div className="v1-seg" role="group" aria-label="View">
              <button type="button" className={view === "cards" ? "on" : ""} onClick={() => setView("cards")} aria-pressed={view === "cards"}>Cards</button>
              <button type="button" className={view === "table" ? "on" : ""} onClick={() => setView("table")} aria-pressed={view === "table"}>Table</button>
            </div>
          </div>
          <div className="v1-meta">
            <span>
              <b>{feed.items.length} shown / {feed.totalMatching} matching evaluated tokens</b>
              {feed.evaluation?<> · {feed.evaluation.evaluated} of {feed.evaluation.baseMatching} base-filter matches evaluated (cap {feed.evaluation.cap}{feed.evaluation.capped?", more not evaluated":""})</>:" · evaluation scope unavailable"}
              {feed.scope?<> · newest {feed.scope.sampled} selected-wallet records (cap {feed.scope.cap}{feed.scope.capped?", older records outside sample":""}) · as of {istTime(feed.scope.asOf)} IST</>:" · cohort scope unavailable"}
            </span>
            <span className="v1-muted">
              {loading ? "Updating · previous snapshot shown" : "Snapshot " + ago(updatedAt, now) + " ago"}
            </span>
          </div>
          <p className="v1-muted">Historical archive counts are among evaluated base-filter matches before historical/observation filtering; not whole-history totals or live signals. Buyer labels are recent retained dated 30d receipts, capped at 500 per evaluated token, not wallet rankings.</p>
          {isSolanaAddress(q.trim())&&<Link prefetch={false} href={"/tokens/"+q.trim()} className="v1-btn v1-btn-ghost">Open exact mint in Keel (outside feed scope) →</Link>}
        </div>

        {error ? (
          <div className="v1-banner" role="status">
            <span>{error}</span>
            <button type="button" className="v1-btn" onClick={() => void fetchFeed(false)}>Retry</button>
          </div>
        ) : null}

        {loading && feed.items.length === 0 ? (
          <div className="v1-grid" aria-busy="true">
            {[0, 1, 2].map((i) => <div key={i} className="v1-skel" />)}
          </div>
        ) : feed.items.length === 0 ? (
          <div className="v1-empty">
            <div className="v1-empty-title">No tokens here</div>
            <p className="v1-muted">
              No matching tokens in the evaluated {tabLabel} sample. Others may not have been evaluated.
            </p>
            {filtersOn ? (
              <button
                type="button"
                className="v1-btn"
                onClick={() => {
                  setVerdict("all");
                  setPhase("all");
                  setQ("");
                }}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : view === "cards" ? (
          <div className={"v1-grid" + (loading ? " v1-grid-loading" : "")}>
            {feed.items.map((t) => (
              <TokenCardV1 key={t.mint} t={t} now={now} />
            ))}
          </div>
        ) : (
          <div className="v1-panel v1-table-wrap">
            <table className="v1-table">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Historical record</th>
                  <th>Direct cap</th>
                  <th>Direct freshness</th>
                  <th>Entry MC</th>
                  <th>Pipzo stored cap</th>
                  <th>Source</th>
                  <th>Age</th>
                  <th>Observed condition</th>
                  <th>Dev</th>
                  <th>Conf / Smart</th>
                </tr>
              </thead>
              <tbody>
                {feed.items.map((t) => (
                  <tr key={t.mint}>
                    <td>
                      <Link href={"/tokens/" + t.mint} prefetch={false} className="v1-table-link">{t.symbol}</Link><br/><Link href={"/v1/" + t.mint} prefetch={false} className="v1-muted">Archive</Link>
                    </td>
                    <td>
                      <span className="v1-muted">{recordLabel(t)}{t.historicalVerdict.at?" · "+istDateTime(t.historicalVerdict.at)+" IST":""}</span>
                    </td>
                    <td>{money(t.observation?.quote?.mc)}</td>
                    <td>{t.observation?.evidence??"Unavailable"}</td>
                    <td>{money(entryMc(t))}</td>
                    <td>{money(t.mcap)}</td>
                    <td>{sourceLabel(t)}</td>
                    <td>{ageLabel(t)}</td>
                    <td>
                      <span className="v1-muted">{conditionLabel(t)}</span>
                    </td>
                    <td>{t.dev.summary === "Dev wallet not yet resolved" ? "Pending" : t.dev.summary}</td>
                    <td>{num(t.confidence)} / {num(t.smartCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="v1-footnote">
          Direct observations are descriptive only. Archived engine records are dated historical facts, not live predictions. Legacy mixed-source phases, waves and gains are withheld.
        </p>
      </div>
    </div>
  );
}
