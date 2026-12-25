"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usd, xs } from "@/lib/ui/format";
import type { V1FeedResponse, V1RunPhase, V1TokenCard, V1VerdictTier } from "@/lib/v1/types";

const POLL_MS = 15_000;

function TokenCardV1({ t }: { t: V1TokenCard }) {
  const c = t.combined;
  return (
    <Link href={"/v1/" + t.mint} className="v1-card">
      <div className="v1-card-top">
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span className="v1-sym">{t.symbol}</span>
          <span className={"v1-phase v1-p-" + t.runState.phase}>{t.runState.phaseLabel}</span>
        </div>
        <span className={"v1-verdict v1-v-" + c.verdict}>
          {c.verdict} · {c.score}
        </span>
      </div>

      <div className={"v1-headline v1-hl-" + c.verdict}>{c.headline}</div>

      <div className="v1-pillars">
        <div className="v1-pillar">
          <div className="v1-pillar-k">True Age</div>
          <div className="v1-pillar-v">
            {t.trueAge.label}
            {t.trueAge.ageGapHours != null && t.trueAge.ageGapHours >= 1 ? (
              <span className="v1-muted"> (seen +{t.trueAge.ageGapHours}h late)</span>
            ) : null}
          </div>
        </div>
        <div className="v1-pillar">
          <div className="v1-pillar-k">Run-State</div>
          <div className="v1-pillar-v">
            Leg {t.runState.legCount || "—"} ·{" "}
            {t.runState.drawdownFromAthPct != null ? `-${Math.round(t.runState.drawdownFromAthPct)}% ATH` : "—"}
          </div>
        </div>
        <div className="v1-pillar">
          <div className="v1-pillar-k">Dev History</div>
          <div className="v1-pillar-v">{t.dev.summary}</div>
        </div>
        <div className="v1-pillar">
          <div className="v1-pillar-k">Thesis (MC-Indep.)</div>
          <div className="v1-pillar-v">
            {t.thesis
              ? `${t.thesis.thesisScore ?? "—"}/100 · ${t.thesis.ceilingLabel ?? t.thesis.verdict}`
              : "Open detail to run"}
          </div>
        </div>
      </div>

      <div className="v1-raw-strip">
        <span>MC {usd(t.mcap)}</span>
        <span>Conf {t.confidence != null ? Math.round(t.confidence) : "—"}</span>
        <span>Smart {t.smartCount ?? "—"}</span>
        <span>KOL {t.kolCount ?? "—"}</span>
        {t.peakX != null ? <span>Peak {xs(t.peakX)}</span> : null}
        <span>OOS 2x {c.historicalBaseRate.oos2xPct}%</span>
      </div>
    </Link>
  );
}

export function V1FeedClient({ initial }: { initial: V1FeedResponse }) {
  const [feed, setFeed] = useState<V1FeedResponse>(initial);
  const [tab, setTab] = useState<"active" | "locked" | "intel" | "below5k">(initial.tab);
  const [verdict, setVerdict] = useState<V1VerdictTier | "all">("all");
  const [phase, setPhase] = useState<V1RunPhase | "all">("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [polling, setPolling] = useState(true);
  const [loading, setLoading] = useState(false);
  const firstRef = useRef(true);

  const fetchFeed = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const sp = new URLSearchParams({ tab, verdict, phase });
        if (q.trim()) sp.set("q", q.trim());
        const res = await fetch("/api/v1/feed?" + sp.toString(), { cache: "no-store" });
        if (res.ok) setFeed((await res.json()) as V1FeedResponse);
      } finally {
        if (!silent) setLoading(false);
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

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-header">
          <div className="v1-brand">
            <h1>Pipzo</h1>
            <span className="v1-badge-v1">V1 COMBINED READ</span>
            <span className="v1-muted">
              True Age · Dev History · Run-State · MC-Independent Thesis
            </span>
          </div>
          <div className="v1-nav">
            <Link href="/v01" className="v1-btn">V0.1 Feed</Link>
            <button
              type="button"
              className={"v1-btn " + (view === "cards" ? "v1-btn-active" : "")}
              onClick={() => setView("cards")}
            >
              Cards
            </button>
            <button
              type="button"
              className={"v1-btn " + (view === "table" ? "v1-btn-active" : "")}
              onClick={() => setView("table")}
            >
              Mobile Table
            </button>
            <button
              type="button"
              className={"v1-btn " + (polling ? "v1-btn-active" : "")}
              onClick={() => setPolling((p) => !p)}
            >
              {polling ? "Live 15s: ON" : "Live: PAUSED"}
            </button>
            <button type="button" className="v1-btn" onClick={() => void fetchFeed(false)}>
              {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </header>

        <div className="v1-filters">
          {(["active", "locked", "intel", "below5k"] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={"v1-btn " + (tab === t ? "v1-btn-active" : "")}
              onClick={() => setTab(t)}
            >
              {t === "below5k" ? "Below $5K" : t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
          <span className="v1-muted" style={{ marginLeft: 4 }}>|</span>
          {(["all", "STRONG", "WATCH", "CAUTIOUS", "AVOID"] as const).map((v) => (
            <button
              key={v}
              type="button"
              className={"v1-btn " + (verdict === v ? "v1-btn-active" : "")}
              onClick={() => setVerdict(v)}
            >
              {v === "all" ? "All Verdicts" : `${v} (${feed.verdictCounts[v]})`}
            </button>
          ))}
          <select
            className="v1-select"
            value={phase}
            onChange={(e) => setPhase(e.target.value as V1RunPhase | "all")}
          >
            <option value="all">All Phases</option>
            <option value="pullback_dip">Pullback / Dip</option>
            <option value="reclaim">Reclaim</option>
            <option value="new_high">New High</option>
            <option value="early_first_leg">Early / 1st Leg</option>
            <option value="distribution">Distribution</option>
            <option value="dead_bleeding">Dead / Bleeding</option>
          </select>
          <input
            className="v1-input"
            placeholder="Search symbol or mint…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ minWidth: 180 }}
          />
          <span className="v1-muted" style={{ marginLeft: "auto" }}>
            {feed.totalMatching} tokens · Quality: {feed.quality.level.toUpperCase()} ({feed.quality.freshPct}% fresh)
          </span>
        </div>

        {feed.items.length === 0 ? (
          <div className="v1-panel">
            <p className="v1-muted" style={{ margin: 0 }}>
              No tokens match the current filter. Try switching Verdict or Phase to All.
            </p>
          </div>
        ) : view === "cards" ? (
          <div className="v1-grid">
            {feed.items.map((t) => (
              <TokenCardV1 key={t.mint} t={t} />
            ))}
          </div>
        ) : (
          <div className="v1-panel v1-table-wrap">
            <table className="v1-table">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Verdict</th>
                  <th>True Age</th>
                  <th>Phase / Leg</th>
                  <th>DD ATH</th>
                  <th>Dev</th>
                  <th>MCap</th>
                  <th>Conf / Smart</th>
                  <th>Combined Read</th>
                </tr>
              </thead>
              <tbody>
                {feed.items.map((t) => (
                  <tr key={t.mint}>
                    <td>
                      <Link href={"/v1/" + t.mint} style={{ color: "#60a5fa", fontWeight: 700, textDecoration: "none" }}>
                        {t.symbol}
                      </Link>
                    </td>
                    <td>
                      <span className={"v1-verdict v1-v-" + t.combined.verdict}>
                        {t.combined.verdict} {t.combined.score}
                      </span>
                    </td>
                    <td>{t.trueAge.label}</td>
                    <td>
                      <span className={"v1-phase v1-p-" + t.runState.phase}>
                        L{t.runState.legCount || 0} {t.runState.phaseLabel}
                      </span>
                    </td>
                    <td>{t.runState.drawdownFromAthPct != null ? `-${Math.round(t.runState.drawdownFromAthPct)}%` : "—"}</td>
                    <td>{t.dev.summary}</td>
                    <td>{usd(t.mcap)}</td>
                    <td>
                      {t.confidence != null ? Math.round(t.confidence) : "—"} / {t.smartCount ?? "—"}
                    </td>
                    <td style={{ whiteSpace: "normal", minWidth: 260 }}>{t.combined.headline}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="v1-muted" style={{ marginTop: 18 }}>
          Probabilities and historical base rates only (walk-forward OOS n=413, 24h purge; dex_paid excluded) — not financial advice.
        </p>
      </div>
    </div>
  );
}
