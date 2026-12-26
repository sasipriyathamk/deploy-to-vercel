"use client";
import { CodexLink } from "@/components/ui/codex-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ago, usd, xs } from "@/lib/ui/format";
import type { V1FeedResponse, V1RunPhase, V1TokenCard, V1VerdictTier } from "@/lib/v1/types";

const POLL_MS = 15_000;

type Tab = "active" | "locked" | "intel" | "below5k";
const TABS: { id: Tab; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "locked", label: "Locked" },
  { id: "intel", label: "Intel" },
  { id: "below5k", label: "Below $5K" },
];
const VERDICTS: (V1VerdictTier | "all")[] = ["all", "STRONG", "WATCH", "CAUTIOUS", "AVOID"];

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

function sourceLabel(t: V1TokenCard): string {
  const labels = [...new Set(t.selectedBuyers.map((b) => b.label).filter(Boolean))];
  if (!labels.length) return na;
  return labels.map((l) => (/seed/i.test(l) ? "Sniper" : l)).join(" + ");
}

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

function TokenCardV1({ t, now }: { t: V1TokenCard; now: number }) {
  const c = t.combined;
  const [open, setOpen] = useState(false);
  const devPending = !t.dev.devWallet && t.dev.summary === "Dev wallet not yet resolved";
  const devText = devPending ? "Pending" : t.dev.summary || na;
  const basis = basisLabel(t);
  const entryAt = t.lock?.at ?? t.intel?.at ?? t.seenAt;

  return (
    <article className={"v1-card v1-card-" + c.verdict + (open ? " v1-card-open" : "")}>
      <div className="v1-card-top">
        <Link href={"/v1/" + t.mint} className="v1-id">
          <TokenAvatar t={t} />
          <span className="v1-id-text">
            <span className="v1-sym-row">
              <span className="v1-sym">{t.symbol || t.mint.slice(0, 6)}</span>
              {t.lock ? <span className="v1-tag v1-tag-lock">Locked</span> : null}
              {t.below5k ? <span className="v1-tag v1-tag-dead">&lt;$5K</span> : null}
            </span>
            <span className="v1-sub">
              <span className={"v1-phase v1-p-" + t.runState.phase}>{t.runState.phaseLabel}</span>
            </span>
          </span>
        </Link>
        <div className="v1-right">
          <span className={"v1-verdict v1-v-" + c.verdict}>
            {c.verdict} <span className="v1-score">{c.score}</span>
          </span>
          <span className="v1-mults">
            <span className={"v1-peak " + multTone(t.peakX)}>{mult(t.peakX)}</span>
            <span className="v1-peak-k">peak</span>
          </span>
        </div>
      </div>

      <p className={"v1-headline v1-hl-" + c.verdict}>{c.headline}</p>

      <div className="v1-stats" role="list">
        <Stat k={basis === "Lock" ? "Entry MC" : "Base MC"} v={money(entryMc(t))} />
        <Stat k="Now MC" v={money(t.mcap)} />
        <Stat k="Now" v={mult(t.nowX)} tone={multTone(t.nowX)} />
        <Stat k="Source" v={sourceLabel(t)} />
        <Stat k="Age" v={ageLabel(t)} />
      </div>

      <div className="v1-card-foot">
        <button
          type="button"
          className="v1-expand"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span>{open ? "Hide details" : "Details"}</span>
          <svg className="v1-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <Link href={"/v1/" + t.mint} className="v1-open">
          Open read <span aria-hidden="true">→</span>
        </Link>
      </div>

      {open ? (
        <div className="v1-drawer">
          <div className="v1-pillars">
            <div className="v1-pillar">
              <div className="v1-pillar-k">True age</div>
              <div className="v1-pillar-v">
                {ageLabel(t)}
                {t.trueAge.ageGapHours != null && t.trueAge.ageGapHours >= 1 ? (
                  <span className="v1-muted"> · seen +{t.trueAge.ageGapHours}h late</span>
                ) : null}
              </div>
            </div>
            <div className="v1-pillar">
              <div className="v1-pillar-k">Run-state</div>
              <div className="v1-pillar-v">
                Leg {t.runState.legCount || na} ·{" "}
                {t.runState.drawdownFromAthPct != null ? `-${Math.round(t.runState.drawdownFromAthPct)}% ATH` : na}
              </div>
            </div>
            <div className="v1-pillar">
              <div className="v1-pillar-k">Dev history</div>
              <div className={"v1-pillar-v" + (devPending ? " v1-pending" : "")}>{devText}</div>
            </div>
            <div className="v1-pillar">
              <div className="v1-pillar-k">Thesis (MC-indep.)</div>
              <div className={"v1-pillar-v" + (t.thesis ? "" : " v1-pending")}>
                {t.thesis
                  ? `${t.thesis.thesisScore ?? na}/100 · ${t.thesis.ceilingLabel ?? t.thesis.verdict}`
                  : "Not run yet"}
              </div>
            </div>
          </div>

          {t.thesis?.reasoning ? <p className="v1-thesis-text">{t.thesis.reasoning}</p> : null}

          <div className="v1-factors">
            <Stat k="Conf" v={num(t.confidence)} />
            <Stat k="Smart" v={num(t.smartCount)} />
            <Stat k="KOL" v={num(t.kolCount)} />
            <Stat k="Holders" v={num(t.holders)} />
            <Stat k="Liq" v={money(t.liqUsd)} />
            <Stat k="OOS 2x" v={c.historicalBaseRate.oos2xPct != null ? c.historicalBaseRate.oos2xPct + "%" : na} />
          </div>

          {c.guardrailTriggered ? <div className="v1-guardrail">Risk guardrail: {c.guardrailTriggered}</div> : null}

          <div className="v1-layers">
            <div>
              <div className="v1-pillar-k">Agreeing</div>
              {c.agreements.length ? (
                <ul className="v1-list v1-agree">{c.agreements.map((a, i) => <li key={i}>{a}</li>)}</ul>
              ) : (
                <p className="v1-muted">No strong positive alignment yet.</p>
              )}
            </div>
            <div>
              <div className="v1-pillar-k">Conflicts &amp; risks</div>
              {c.conflicts.length ? (
                <ul className="v1-list v1-conflict">{c.conflicts.map((a, i) => <li key={i}>{a}</li>)}</ul>
              ) : (
                <p className="v1-muted">No major layer conflicts flagged.</p>
              )}
            </div>
          </div>

          <div className="v1-drawer-foot">
            <CopyMint mint={t.mint} />
            <span className="v1-muted">
              {basis}
              {entryAt ? " · " + ago(entryAt, now) + " ago" : ""}
            </span>
            <span className="v1-links">
              <a href={"https://dexscreener.com/solana/" + t.mint} target="_blank" rel="noreferrer">DexScreener</a>
              <CodexLink mint={t.mint}/><a href={"https://gmgn.ai/sol/token/" + t.mint} target="_blank" rel="noreferrer">GMGN</a>
            </span>
          </div>
        </div>
      ) : null}
    </article>
  );
}

export function V1FeedClient({ initial }: { initial: V1FeedResponse }) {
  const [feed, setFeed] = useState<V1FeedResponse>(initial);
  const [tab, setTab] = useState<Tab>(initial.tab);
  const [verdict, setVerdict] = useState<V1VerdictTier | "all">("all");
  const [phase, setPhase] = useState<V1RunPhase | "all">("all");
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
        const sp = new URLSearchParams({ tab, verdict, phase });
        if (q.trim()) sp.set("q", q.trim());
        const res = await fetch("/api/v1/feed?" + sp.toString(), { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const json = (await res.json()) as V1FeedResponse;
        if (req !== reqRef.current) return;
        setFeed(json);
        setUpdatedAt(Date.now());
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
  const running = useMemo(() => feed.running ?? [], [feed.running]);

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-header">
          <div className="v1-brand">
            <h1>
              Pipzo <span className="v1-badge-v1">V1</span>
            </h1>
            <p className="v1-brand-sub">Combined read · True age · Dev · Run-state · Thesis</p>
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

        <section className="v1-kpis" aria-label="Pipzo V1 summary">
          <div className="v1-kpi">
            <div className="v1-kpi-k">Locked</div>
            <div className="v1-kpi-v">{s.lockedCount}</div>
            <div className="v1-kpi-s">{s.hit2xCount} hit 2x</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Running</div>
            <div className="v1-kpi-v v1-x-up">{s.runningCount}</div>
            <div className="v1-kpi-s">&gt;1x · fresh</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">STRONG</div>
            <div className="v1-kpi-v v1-x-up2">{feed.verdictCounts.STRONG}</div>
            <div className="v1-kpi-s">in {tabLabel}</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Best</div>
            <div className="v1-kpi-v">{mult(s.bestPeakX)}</div>
            <div className="v1-kpi-s">{s.bestSymbol ?? na}</div>
          </div>
          <div className="v1-kpi">
            <div className="v1-kpi-k">Data</div>
            <div className={"v1-kpi-v v1-q-" + feed.quality.level}>{feed.quality.freshPct}%</div>
            <div className="v1-kpi-s">{feed.quality.level}</div>
          </div>
        </section>

        {running.length > 0 && tab !== "below5k" ? (
          <section className="v1-running" aria-label="Running now">
            <div className="v1-running-h">
              <span className="v1-running-title">Running now</span>
              <span className="v1-muted">{running.length}</span>
            </div>
            <div className="v1-running-row">
              {running.map((t) => (
                <Link key={t.mint} href={"/v1/" + t.mint} className="v1-run-chip">
                  <span className="v1-run-sym">{t.symbol}</span>
                  <span className={"v1-run-x " + multTone(t.nowX)}>{mult(t.nowX)}</span>
                  <span className={"v1-run-dot v1-dot-" + t.combined.verdict} title={t.combined.verdict} aria-label={t.combined.verdict} />
                </Link>
              ))}
            </div>
          </section>
        ) : null}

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
          <div className="v1-pills" role="group" aria-label="Verdict filter">
            {VERDICTS.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={verdict === v}
                className={"v1-pill " + (verdict === v ? "v1-pill-active" : "") + (v !== "all" ? " v1-pill-" + v : "")}
                onClick={() => setVerdict(v)}
              >
                {v === "all" ? "All verdicts" : v}
                {v !== "all" ? <span className="v1-pill-n">{feed.verdictCounts[v]}</span> : null}
              </button>
            ))}
          </div>
          <div className="v1-tools">
            <select
              className="v1-select"
              aria-label="Run-state phase"
              value={phase}
              onChange={(e) => setPhase(e.target.value as V1RunPhase | "all")}
            >
              <option value="all">All phases</option>
              <option value="pullback_dip">Pullback / Dip</option>
              <option value="reclaim">Reclaim</option>
              <option value="new_high">New High</option>
              <option value="early_first_leg">Early / 1st Leg</option>
              <option value="distribution">Distribution</option>
              <option value="dead_bleeding">Dead / Bleeding</option>
            </select>
            <label className="v1-search">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                className="v1-input"
                placeholder="Search symbol or mint"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Search symbol or mint"
              />
            </label>
            <div className="v1-seg" role="group" aria-label="View">
              <button type="button" className={view === "cards" ? "on" : ""} onClick={() => setView("cards")} aria-pressed={view === "cards"}>Cards</button>
              <button type="button" className={view === "table" ? "on" : ""} onClick={() => setView("table")} aria-pressed={view === "table"}>Table</button>
            </div>
          </div>
          <div className="v1-meta">
            <span>
              <b>{feed.totalMatching}</b> {tabLabel} token{feed.totalMatching === 1 ? "" : "s"}
              {filtersOn ? " match filters" : ""}
            </span>
            <span className="v1-muted">
              {loading ? "Updating…" : "Updated " + ago(updatedAt, now) + " ago"}
            </span>
          </div>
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
              Nothing in {tabLabel} matches the current filters.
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
                  <th>Verdict</th>
                  <th>Peak</th>
                  <th>Now</th>
                  <th>Entry MC</th>
                  <th>Now MC</th>
                  <th>Source</th>
                  <th>Age</th>
                  <th>Phase / Leg</th>
                  <th>Dev</th>
                  <th>Conf / Smart</th>
                </tr>
              </thead>
              <tbody>
                {feed.items.map((t) => (
                  <tr key={t.mint}>
                    <td>
                      <Link href={"/v1/" + t.mint} className="v1-table-link">{t.symbol}</Link>
                    </td>
                    <td>
                      <span className={"v1-verdict v1-v-" + t.combined.verdict}>
                        {t.combined.verdict} {t.combined.score}
                      </span>
                    </td>
                    <td className={multTone(t.peakX)}>{mult(t.peakX)}</td>
                    <td className={multTone(t.nowX)}>{mult(t.nowX)}</td>
                    <td>{money(entryMc(t))}</td>
                    <td>{money(t.mcap)}</td>
                    <td>{sourceLabel(t)}</td>
                    <td>{ageLabel(t)}</td>
                    <td>
                      <span className={"v1-phase v1-p-" + t.runState.phase}>
                        L{t.runState.legCount || 0} {t.runState.phaseLabel}
                      </span>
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
          Probabilities and historical base rates only (walk-forward OOS n=413, 24h purge; dex_paid excluded). Not financial advice.
        </p>
      </div>
    </div>
  );
}
