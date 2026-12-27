import type { ConfidenceLevel, TokenForecastV3 } from "@/lib/forecast/compute-v3";
import type { SocialReportView } from "@/lib/social-research/types";
import { istDateTime, usd } from "@/lib/ui/format";
import type { ReactNode } from "react";
import "./forecast-card.css";

const pct = (p: number) => `${(p * 100).toFixed(1)}%`;
const ddPct = (mult: number) => `${Math.round((mult - 1) * 100)}%`;

function ConfPill({ level, n }: { level: ConfidenceLevel; n: number }) {
  return (
    <span className="keel-fc-pill" data-lvl={level} title={`Sample size n=${n.toLocaleString("en-US")}`}>
      n={n.toLocaleString("en-US")} · {level}
    </span>
  );
}

export function ForecastCard({ forecast, verdict, social }: { forecast: TokenForecastV3; verdict?: ReactNode; social?: SocialReportView | null }) {
  const [winStart, winEnd] = forecast.trainingWindow;

  if (forecast.status === "insufficient_data" || !forecast.risk6h || !forecast.risk1h || !forecast.risk24h || !forecast.drawdown || !forecast.waves) {
    return (
      <section className="keel-fc" aria-labelledby="keel-fc-title">
        {verdict}
        <header className="keel-fc-head">
          <div>
            <h2 id="keel-fc-title">Risk Forecast (v3)</h2>
            <p className="keel-fc-sub">Insufficient data to score this token reliably.</p>
          </div>
          <span className="keel-fc-pill" data-lvl="low">insufficient data</span>
        </header>
        {forecast.dataGaps.length > 0 && (
          <p className="keel-fc-meta">Missing inputs: {forecast.dataGaps.join(" · ")}</p>
        )}
        <footer className="keel-fc-foot">
          <span>{forecast.modelVersion} · trained {winStart} to {winEnd}</span>
          <span>Probabilities &amp; historical ranges — not financial advice.</span>
        </footer>
      </section>
    );
  }

  const r6 = forecast.risk6h;
  const r1 = forecast.risk1h;
  const o = forecast.outlook;
  const r24 = forecast.risk24h;
  const riskTone = r6.pDrop70 >= 0.5 ? "high" : r6.pDrop70 >= 0.25 ? "med" : "low";
  const survCls = r6.pSurvival >= 0.75 ? "ok" : r6.pSurvival >= 0.5 ? "warn" : "risk";
  const dip = forecast.dipRecovery;
  const intel = forecast.intelSignal;

  return (
    <section className="keel-fc" aria-labelledby="keel-fc-title">
      {verdict}
      <header className="keel-fc-head">
        <div>
          <h2 id="keel-fc-title">Risk-First Forecast</h2>
          <p className="keel-fc-sub">
            Stage at lock: <b>{forecast.archetypeAtT0}</b> · {forecast.obsCount} stored obs
            {forecast.forecastAt ? ` · scored ${istDateTime(Date.parse(forecast.forecastAt))} IST` : ""}
          </p>
        </div>
        <div className="keel-fc-badges">
          <ConfPill level={forecast.overallConfidence} n={r6.n} />
          <span className="keel-fc-pill">{forecast.modelVersion}</span>
        </div>
      </header>

      {o && <div className="keel-fc-box">
        <b>6h opportunity · Experimental</b>
        {o.status==="ok" && o.first!=null && o.crash!=null && o.triple!=null && o.five!=null ?
          <><p>2× before −50% <b>{pct(o.first)}</b> · Shadow crash estimate {pct(o.crash)}</p>
          <p>Reach 3× {pct(o.triple)} · Reach 5× {pct(o.five)} · Sparse outcomes</p>
          <p className="keel-fc-meta">{o.window} cohort · n={o.n} · Historical median time among winners {o.medianWinMinutes} min · MC paths before costs
          {o.missing?.length ? " · Imputed "+o.missing.join(", ") : ""}</p></> :
          <p>Unavailable · Requires a recent, sufficiently complete score within 75 minutes of lock.</p>}
      </div>}
      <div className="keel-fc-grid">
        {/* 1. Headline: 6h Survival & Crash-70% Risk + 1h / 24h */}
        <div className="keel-fc-box headline" data-risk={riskTone}>
          <div className="keel-fc-label">
            <span>6h Survival / −70% Crash Risk</span>
            <ConfPill level={r6.confidence} n={r6.n} />
          </div>
          <div className="keel-fc-big">
            <span className={survCls}>{pct(r6.pSurvival)}</span>{" "}
            <span style={{ fontSize: "0.85rem", fontWeight: 500, color: "#9eb0c6" }}>
              survive · {pct(r6.pDrop70)} crash
            </span>
          </div>
          <div className="keel-fc-horizons">
            <div className="keel-fc-h">
              <span className="dim">1h crash</span>
              <b>{pct(r1.pDrop70)}</b>
              <span className="dim">n={r1.n} · {r1.confidence}</span>
            </div>
            <div className="keel-fc-h">
              <span className="dim">6h crash</span>
              <b>{pct(r6.pDrop70)}</b>
              <span className="dim">n={r6.n} · {r6.confidence}</span>
            </div>
            <div className="keel-fc-h">
              <span className="dim">24h crash <span className="keel-fc-pill" data-tone="drift">drifting</span></span>
              <b>{pct(r24.pDrop70)}</b>
              <span className="dim">n={r24.n} · {r24.confidence}</span>
            </div>
          </div>
        </div>

        {/* 2. Live Confirmed Dip Recovery */}
        <div className={`keel-fc-box ${dip?.active ? "dip-live" : ""}`}>
          <div className="keel-fc-label">
            <span>Confirmed Dip Recovery (≥25% + 5% bounce)</span>
            {dip ? <ConfPill level={dip.confidence} n={dip.n} /> : <span className="keel-fc-pill">standby</span>}
          </div>
          {dip ? (
            <>
              <div className="keel-fc-big">
                <span className={dip.pReturnPriorHigh >= 0.5 ? "ok" : dip.pReturnPriorHigh >= 0.25 ? "warn" : "risk"}>
                  {pct(dip.pReturnPriorHigh)}
                </span>{" "}
                <span style={{ fontSize: "0.82rem", fontWeight: 500, color: "#9eb0c6" }}>
                  model estimate of returning to the prior high
                </span>
              </div>
              <p className="keel-fc-meta">
                {dip.recoveredAlready ? "This token already reclaimed its prior high after this dip · " : "Active dip, prior high not reclaimed yet · "}
                Depth <b>−{dip.depthPct.toFixed(0)}%</b> ({dip.depthBucket}) · trough {usd(dip.troughMc)} vs high {usd(dip.priorHighMc)}<br />
                Depth-table base: <b>{pct(dip.tableReturnRate)}</b> return · median <b>{dip.medianRecoveryMin}m</b> · new high {pct(dip.tableNewHighRate)}
              </p>
            </>
          ) : (
            <p className="keel-fc-meta" style={{ marginTop: 8 }}>
              No confirmed ≥25% dip (with ≥5% bounce off trough) recorded yet. Recovery odds appear live once a dip confirms.
            </p>
          )}
        </div>

        {/* 3. Drawdown Range (p10 / p50 / p90) */}
        <div className="keel-fc-box">
          <div className="keel-fc-label">
            <span>Drawdown Range ({forecast.drawdown.h6.bucketLabel})</span>
            <ConfPill level={forecast.drawdown.h6.confidence} n={forecast.drawdown.h6.n} />
          </div>
          <table className="keel-fc-dd">
            <thead>
              <tr><th>Horizon</th><th>p10</th><th>p50</th><th>p90</th><th>n / conf</th></tr>
            </thead>
            <tbody>
              {[forecast.drawdown.h1, forecast.drawdown.h6, forecast.drawdown.h24].map((d) => (
                <tr key={d.horizon}>
                  <td>{d.horizon}</td>
                  <td>{ddPct(d.p10)}</td>
                  <td><b>{ddPct(d.p50)}</b></td>
                  <td>{ddPct(d.p90)}</td>
                  <td>{d.n} · {d.confidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 4. Upside Signal (Intel >= 3 ONLY) + Markov Waves (low weight) */}
        <div className="keel-fc-box">
          <div className="keel-fc-label">
            <span>Upside Signal &amp; Waves</span>
            <ConfPill level={intel.confidence} n={intel.n} />
          </div>
          <p className="keel-fc-meta" style={{ marginTop: 6 }}>
            <b>Intel ≥{intel.minWallets} wallets at lock:</b>{" "}
            {intel.active ? (
              <span style={{ color: "#67e6ab" }}>
                Active ({intel.walletsAtT0} wallets) — historical {pct(intel.rate)} vs {pct(intel.baseRate)} base ({intel.lift.toFixed(2)}× lift, CI {intel.liftCi95[0]}–{intel.liftCi95[1]})
              </span>
            ) : (
              <span>Inactive ({intel.walletsAtT0} wallet{intel.walletsAtT0 === 1 ? "" : "s"}). Rule fires at ≥{intel.minWallets} ({intel.lift.toFixed(2)}× lift, n={intel.n}).</span>
            )}
          </p>
          <p className="keel-fc-meta" style={{ marginTop: 5 }}>
            Static lock-only upside failed earlier validation. The experimental outlook uses a subsequent score snapshot.
          </p>
          <p className="keel-fc-meta" style={{ marginTop: 6, paddingTop: 6, borderTop: "1px solid #1f2e42" }}>
            <b>Expected waves (Markov, low weight):</b> <b>{forecast.waves.expectedWaves.toFixed(2)}</b> for <i>{forecast.waves.archetype}</i> stage{" "}
            <span className="dim">(n={forecast.waves.n} · {forecast.waves.confidence})</span>
          </p>
        </div>
      </div>

      {social ? (
        <p className="keel-fc-meta" style={{ marginTop: "0.5rem" }}>
          Social (display only): heat <b>{social.heat}/100</b> · {social.counts.posts} posts ({social.counts.verified} verified)
          {social.counts.fomoCount > 0 ? ` · ${social.counts.fomoCount} FOMO theses` : ""}
          {" · "}fetched {istDateTime(social.fetchedAt)} IST
        </p>
      ) : null}

      <footer className="keel-fc-foot">
        <span>
          {forecast.modelVersion} · window {winStart}–{winEnd}
          {forecast.dataGaps.length > 0 ? ` · gaps: ${forecast.dataGaps.join(", ")}` : ""}
        </span>
        <span>Probabilities &amp; historical ranges — not financial advice.</span>
      </footer>
    </section>
  );
}
