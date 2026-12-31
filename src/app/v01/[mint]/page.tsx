import "../v01.css";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV01TokenDetail } from "@/lib/v01/data";
import { getV01AiCostEstimate } from "@/lib/v01/ai-verdict";
import { V01DetailLiveClient } from "@/components/v01/v01-detail-client";
import { ForecastCard } from "@/components/ui/forecast-card";
import { ForecastVerdictBanner } from "@/components/ui/forecast-verdict";
import { ProAlertCard } from "@/components/ui/pro-alert-card";
import { PumpThesisCard } from "@/components/ui/pump-thesis-card";
import { McChart } from "@/components/ui/mc-chart";
import { SNAP_KIND_LABEL } from "@/lib/ui/snapshots";
import { istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

const MILESTONE_LABEL: Record<string, string> = {
  first_seen: "First seen",
  conf80_lock: "Conf80 lock",
  new_peak: "New peak",
  gain_2x: "Hit 2x",
  gain_3x: "Hit 3x",
  gain_5x: "Hit 5x",
};

const mLabel = (k: string) => MILESTONE_LABEL[k] ?? k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const n0 = (v: number | null) => (v == null ? "—" : String(Math.round(v)));
const pc = (v: number | null) => (v == null ? "—" : v.toFixed(1) + "%");

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  return { title: "Pipzo V0.1 · " + short(mint) };
}

export default async function PipzoV01TokenPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) notFound();

  const db = await getDb();
  const [data, aiEstimate] = await Promise.all([
    loadV01TokenDetail(db, mint, { readOnly: true }),
    getV01AiCostEstimate(db),
  ]);
  if (!data) notFound();

  const { detail, life, allMilestones, snaps, proAlert, pumpTheses, socialReport, forecast, v01Signals, verdicts, quality, selectedBuyers } = data;
  const t = detail.item;
  const lockSnap = snaps.find((x) => x.kind === "lock") ?? null;
  const lockMc = t.lock?.entry ?? lockSnap?.mcap ?? null;

  return (
    <div className="v01-root">
      <V01DetailLiveClient
        mint={mint}
        symbol={t.symbol}
        name={t.name}
        image={t.image}
        basis={t.basis}
        lockConf={t.lock?.conf ?? null}
        lockEntry={t.lock?.entry ?? null}
        hasIntel={Boolean(t.intel)}
        graduated={t.graduated}
        preGrad={detail.preGrad}
        waitedLock={data.waitedLock}
        deepnetsVerdict={data.deepnetsVerdict}
        selectedBuyers={selectedBuyers}
        initialLive={{
          generatedAt: data.generatedAt,
          mcap: t.mcap,
          priceAt: t.priceAt,
          nowX: t.nowX,
          peakX: t.peakX,
          liq: detail.liq,
          volH1: detail.volH1,
          buysH1: detail.buysH1,
          sellsH1: detail.sellsH1,
          holders: detail.holders,
          holderSource: detail.holderSource,
          holderAt: detail.holderAt,
          top10: detail.top10,
          insiderPct: detail.insiderPct,
          primaryPool: detail.primaryPool,
          primaryLiqUsd: detail.primaryLiqUsd,
          primaryLpLockPct: detail.primaryLpLockPct,
          largestNonPoolPct: detail.largestNonPoolPct,
          confidence: t.confidence,
          smartCount: data.smartCount,
          kolCount: data.kolCount,
          intelWalletCount: data.intelWalletCount,
          below5k: data.below5k,
          quality,
          milestoneCount: allMilestones.length,
          snapshotCount: snaps.length,
        }}
        initialVerdicts={verdicts}
        initialAiEstimate={aiEstimate}
      />

      <div className="v01-wrap">
        {/* V0.1 Calibrated Research Signals (V0.1 ONLY — forecast_v3 untouched) */}
        <section className="v01-section v01-panel" aria-label="V0.1 Calibrated Research Signals">
          <div className="v01-sec-head">
            <h2>V0.1 Calibrated Forecast Signals (Single-Feature PIT)</h2>
            <span className="v01-pill blue">conf80_locks · n = 1,034</span>
          </div>
          <p className="v01-muted" style={{ marginTop: 0, lineHeight: 1.5 }}>{v01Signals.calibrationNote}</p>
          <div className="v01-stats" style={{ marginBottom: 12 }}>
            <div className="v01-stat">
              <div className="v01-stat-label">Calibrated Death Risk</div>
              <div className="v01-stat-val" style={{ color: v01Signals.calibratedDeathPct != null && v01Signals.calibratedDeathPct >= 80 ? "var(--v01-red)" : v01Signals.calibratedDeathPct != null && v01Signals.calibratedDeathPct <= 40 ? "var(--v01-green)" : "var(--v01-amber)" }}>
                {v01Signals.calibratedDeathPct != null ? v01Signals.calibratedDeathPct.toFixed(1) + "%" : "—"}
              </div>
              <div className="v01-stat-sub">Base 69.1% · ROC 0.851 (momentum)</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Empirical 2x Rate</div>
              <div className="v01-stat-val" style={{ color: "var(--v01-blue)" }}>
                {v01Signals.calibrated2xPct != null ? v01Signals.calibrated2xPct.toFixed(1) + "%" : "25.8%"}
              </div>
              <div className="v01-stat-sub">Base 25.8% · ROC 0.715 (pair age)</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Intel Wallets</div>
              <div className="v01-stat-val">{v01Signals.intelWallets}</div>
              <div className="v01-stat-sub">{v01Signals.intelWallets >= 3 ? ">=3 lift 1.28× (n=239)" : "Needs >=3 for lift"}</div>
            </div>
            <div className="v01-stat">
              <div className="v01-stat-label">Waited Lock</div>
              <div className="v01-stat-val">{v01Signals.waitedLock ? "Yes" : "No"}</div>
              <div className="v01-stat-sub">{v01Signals.waitedLock ? "45.3% 2x (n=95, low conf)" : "Direct lock"}</div>
            </div>
          </div>
          {v01Signals.signals.length > 0 ? (
            <div style={{ display: "grid", gap: 8 }}>
              {v01Signals.signals.map((s) => (
                <div key={s.id} className="v01-signal-item">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>{s.label}</strong>
                    <div className="v01-tags">
                      <span className={"v01-tag " + (s.tone === "positive" ? "green" : s.tone === "risk" ? "red" : "")}>
                        {s.metric}: {s.ratePct.toFixed(1)}% ({s.lift}) · n={s.n}
                      </span>
                      {s.confidence === "low" && <span className="v01-tag amber">Low conf (&lt;100)</span>}
                    </div>
                  </div>
                  <div className="v01-muted">Value: <strong style={{ color: "var(--v01-text)" }}>{s.featureValue}</strong> — {s.note}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="v01-muted">Pre-lock momentum and pair age not yet captured for this token.</p>
          )}
          <p className="v01-muted" style={{ marginTop: 10, marginBottom: 0, fontSize: 11 }}>{v01Signals.modelNote} {v01Signals.cohortNote}</p>
        </section>

        {/* Existing Theses */}
        <section className="v01-section">
          {life?.thesis && (
            <div className="v01-panel" style={{ marginBottom: 12 }}>
              <div className="v01-sec-head"><h2>Lifecycle Thesis</h2></div>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>{life.thesis}</p>
            </div>
          )}
          <PumpThesisCard
            key={mint + ":" + pumpTheses.attemptedAt + ":" + pumpTheses.status}
            mint={mint}
            initial={pumpTheses}
            configured={Boolean(process.env.PUMPFOMO_API_KEY?.trim())}
          />
        </section>

        {/* Existing Forecast Card (unmodified forecast_v3) & Pro Alert Card */}
        {forecast && (
          <section className="v01-section">
            <ForecastCard forecast={forecast} verdict={<ForecastVerdictBanner forecast={forecast} />} social={socialReport} />
          </section>
        )}
        {proAlert && (
          <section className="v01-section">
            <ProAlertCard alert={proAlert} />
          </section>
        )}

        {/* Chart & Full Milestones History (NOTHING HIDDEN) */}
        <div className="v01-detail-grid two">
          <section className="v01-panel">
            <div className="v01-sec-head">
              <h2>Market Cap Chart</h2>
              <span className="v01-muted">
                {detail.chart.length} pts{detail.chart.length ? " · " + istTime(detail.chart[0]!.t) + "–" + istTime(detail.chart[detail.chart.length - 1]!.t) + " IST" : ""}
              </span>
            </div>
            <McChart points={detail.chart} lockAt={t.lock?.at ?? null} lockMc={t.lock?.entry ?? null} />
          </section>

          <section className="v01-panel">
            <div className="v01-sec-head">
              <h2>Full Milestones History ({allMilestones.length})</h2>
              <span className="v01-muted">All events shown · scrollable</span>
            </div>
            {allMilestones.length > 0 ? (
              <div className="v01-scroll-box">
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {allMilestones.map((m, i) => (
                    <div key={m.kind + "-" + m.at + "-" + i} className="v01-wallet-row">
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>{mLabel(m.kind)}</div>
                        <div className="v01-muted" style={{ fontSize: 11 }}>
                          {istDateTime(Date.parse(m.at))} IST{m.confidence != null ? " · conf " + m.confidence : ""}
                        </div>
                      </div>
                      <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{usd(m.mcapUsd)}</div>
                        {m.toNowPct != null && (
                          <div className={"v01-mult " + (m.toNowPct >= 0 ? "up" : "down")} style={{ fontSize: 11 }}>
                            → now {m.toNowPct >= 0 ? "+" : ""}{m.toNowPct.toFixed(0)}%
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="v01-muted">No milestones recorded yet.</p>
            )}
          </section>
        </div>

        {/* Full Snapshots History */}
        <section className="v01-section v01-panel">
          <div className="v01-sec-head">
            <h2>Snapshots History ({snaps.length})</h2>
            <span className="v01-muted">{lockSnap ? "Lock snapshot highlighted · full progression" : "Chronological captures"}</span>
          </div>
          {snaps.length > 0 ? (
            <div className="v01-table-wrap v01-scroll-box" style={{ maxHeight: 420 }}>
              <table className="v01-table">
                <thead>
                  <tr>
                    <th>Snapshot (IST)</th>
                    <th className="r">MC</th>
                    <th className="r">Conf</th>
                    <th className="r">Safety</th>
                    <th className="r">Mom</th>
                    <th className="r">Flow</th>
                    <th className="r">Liq</th>
                    <th className="r">Holders</th>
                    <th className="r">Bundler</th>
                    <th className="r">Top10</th>
                    <th className="r">Insiders</th>
                    <th className="r">Dev</th>
                    <th className="r">KOL</th>
                    <th className="r">Smart</th>
                    <th className="r">1h</th>
                    <th className="r">Vol/MC</th>
                  </tr>
                </thead>
                <tbody>
                  {snaps.map((s) => (
                    <tr key={s.id} style={s.kind === "lock" ? { background: "rgba(56, 189, 248, 0.1)" } : undefined}>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <strong>{SNAP_KIND_LABEL[s.kind] ?? s.kind}</strong>{" "}
                        <span className="v01-muted">{istDateTime(s.at)}</span>
                      </td>
                      <td className="r" style={{ whiteSpace: "nowrap" }}>
                        <strong>{usd(s.mcap)}</strong>
                        {s.kind !== "lock" && lockMc && s.mcap && s.at && lockSnap?.at && s.at > lockSnap.at && (
                          <span className="v01-muted"> {xs(s.mcap / lockMc)}</span>
                        )}
                      </td>
                      <td className="r">{n0(s.conf)}</td>
                      <td className="r">{n0(s.safety)}</td>
                      <td className="r">{n0(s.momentum)}</td>
                      <td className="r">{n0(s.flow)}</td>
                      <td className="r">{usd(s.liq)}</td>
                      <td className="r">{n0(s.holders)}</td>
                      <td className="r">{pc(s.bundler)}</td>
                      <td className="r">{pc(s.top10)}</td>
                      <td className="r">{pc(s.insiders)}</td>
                      <td className="r">{pc(s.dev)}</td>
                      <td className="r">{n0(s.kol)}</td>
                      <td className="r">{n0(s.smart)}</td>
                      <td className="r">
                        {s.chgH1 == null ? "—" : <span className={"v01-mult " + (s.chgH1 >= 0 ? "up" : "down")}>{s.chgH1 >= 0 ? "+" : "−"}{Math.abs(s.chgH1).toFixed(0)}%</span>}
                      </td>
                      <td className="r">{s.volMc == null ? "—" : s.volMc.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="v01-muted">No snapshots stored yet for this token.</p>
          )}
        </section>
      </div>
    </div>
  );
}
