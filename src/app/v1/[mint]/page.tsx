import {Ownership} from "@/components/ui/ownership";
import "../v1.css";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV1TokenDetail } from "@/lib/v1/data";
import { V1CopyMint, V1DetailActions } from "@/components/v1/v1-detail-client";
import { V1ResearchSnapshots } from "@/components/v1/v1-research-snapshots";
import { listResearchSnapshots } from "@/lib/v1/research-snapshots";
import { sql } from "drizzle-orm";
import { asDate, asRows } from "@/lib/db/rows";
import { ForecastAbstention } from "@/components/ui/forecast-abstention";
import { ProAlertCard } from "@/components/ui/pro-alert-card";
import { PumpThesisCard } from "@/components/ui/pump-thesis-card";
import { McChart } from "@/components/ui/mc-chart";
import { SNAP_KIND_LABEL } from "@/lib/ui/snapshots";
import { istDateTime, short, usd, xs } from "@/lib/ui/format";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const preferredRegion = "sin1";

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  return { title: "Pipzo V1 · " + short(mint) };
}

export default async function PipzoV1TokenPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) notFound();

  const db = await getDb();
  const data = await loadV1TokenDetail(db, mint, { readOnly: true, publicPresentation:true });
  if (!data) notFound();

  const { v01, trueAge, dev, runState, thesis, combined, aiEstimate } = data;
  const [researchSnapshots, strongRow] = await Promise.all([
    listResearchSnapshots(db, mint).catch(() => []),
    db
      .execute(sql`SELECT strong_at FROM pipzo.strong_entries_v1 WHERE mint = ${mint} AND entry_kind = 'first' LIMIT 1`)
      .then((r) => asRows<{ strong_at: unknown }>(r)[0] ?? null)
      .catch(() => null),
  ]);
  const strongAt = asDate(strongRow?.strong_at)?.getTime() ?? null;
  const t = v01.detail.item;
  const lockSnap = v01.snaps.find((x) => x.kind === "lock") ?? null;
  const lockMc = t.lock?.entry ?? lockSnap?.mcap ?? null;

  return (
    <div className="v1-root">
      <div className="v1-wrap">
        <header className="v1-dhead">
          <div className="v1-dhead-row">
            <Link href="/v1" className="v1-back" aria-label="Back to V1 feed">
              <span aria-hidden="true">←</span> V1
            </Link>
            <div className="v1-dtitle">
              <h1>{t.symbol}</h1>
              {t.name ? <span className="v1-dname">{t.name}</span> : null}
            </div>
          </div>
          <div className="v1-dactions">
            <span className={"v1-verdict v1-v-" + combined.verdict}>
              {combined.verdict} · {combined.score}/100
            </span>
            <V1CopyMint mint={mint} />
            <a href={"https://dexscreener.com/solana/" + mint} target="_blank" rel="noreferrer" className="v1-btn">
              DexScreener
            </a>
            <CodexLink mint={mint}/><a href={"https://gmgn.ai/sol/token/" + mint} target="_blank" rel="noreferrer" className="v1-btn">
              GMGN
            </a>
            <Link href={"/v01/" + mint} className="v1-btn v1-btn-ghost">V0.1</Link>
          </div>
          <div className="v1-dstats">
            <div className="v1-dstat">
              <div className="v1-stat-k">{t.lock ? "Entry MC" : "Base MC"}</div>
              <div className="v1-stat-v">{usd(t.baseMcap ?? lockMc)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Now MC</div>
              <div className="v1-stat-v">{usd(t.mcap)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Peak</div>
              <div className="v1-stat-v">{xs(t.peakX)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Now</div>
              <div className="v1-stat-v">{xs(t.nowX)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">True age</div>
              <div className="v1-stat-v">{trueAge.label || "Unknown"}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Source</div>
              <div className="v1-stat-v">{t.lock ? "Lock" : t.intel ? "Intel" : "Seen"}</div>
            </div>
          </div>
        </header>
      <Ownership data={v01.detail}/>

        {/* ONE COMBINED READ */}
        <section className="v1-panel">
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
            <h2 style={{ margin: 0 }}>Combined Read</h2>
            <span className={"v1-phase v1-p-" + runState.phase}>{runState.summary}</span>
          </div>

          <div className={"v1-headline v1-hl-" + combined.verdict} style={{ marginTop: 10, fontSize: "0.96rem" }}>
            {combined.headline}
          </div>

          {combined.guardrailTriggered ? (
            <div className="v1-guardrail">
              Risk Guardrail Active: {combined.guardrailTriggered} (safety override, separate from backtested score)
            </div>
          ) : null}

          <div className="v1-layers-grid" style={{ marginTop: 12, marginBottom: 0 }}>
            <div>
              <div className="v1-pillar-k">Layers Agreeing</div>
              {combined.agreements.length ? (
                <ul className="v1-list v1-agree">
                  {combined.agreements.map((a, i) => <li key={i}>{a}</li>)}
                </ul>
              ) : (
                <p className="v1-muted">No strong positive alignment yet.</p>
              )}
            </div>
            <div>
              <div className="v1-pillar-k">Conflicts &amp; Risks</div>
              {combined.conflicts.length ? (
                <ul className="v1-list v1-conflict">
                  {combined.conflicts.map((c, i) => <li key={i}>{c}</li>)}
                </ul>
              ) : (
                <p className="v1-muted">No major layer conflicts flagged.</p>
              )}
            </div>
          </div>

          <div className="v1-raw-strip" style={{ marginTop: 12 }}>
            <span>
              Walk-Forward OOS Base Rate ({combined.historicalBaseRate.tier}, n={combined.historicalBaseRate.n}
              {combined.historicalBaseRate.lowConf ? ", LOW CONF <100" : ""}):
            </span>
            <span>Fwd 2x: {combined.historicalBaseRate.oos2xPct}%</span>
            <span>Fwd 1.5x: {combined.historicalBaseRate.oos15xPct}%</span>
            <span>Fwd Death: {combined.historicalBaseRate.oosDeathPct}%</span>
            <span>Probabilities only — not financial advice.</span>
          </div>
        </section>

        {/* TRUE AGE & RUN-STATE */}
        <div className="v1-layers-grid">
          <div className="v1-panel" style={{ marginBottom: 0 }}>
            <h2>True Token Age</h2>
            <div style={{ fontSize: "1.3rem", fontWeight: 700, marginBottom: 6 }}>{trueAge.label}</div>
            <div className="v1-muted" style={{ display: "grid", gap: 4 }}>
              <div>
                True Created (IST):{" "}
                {trueAge.trueCreatedAt ? istDateTime(trueAge.trueCreatedAt) : "Unknown"}
                {trueAge.creationSource ? ` (${trueAge.creationSource})` : ""}
              </div>
              <div>
                Keel First Seen (IST):{" "}
                {trueAge.keelSeenAt ? istDateTime(trueAge.keelSeenAt) : "N/A"}
              </div>
              {trueAge.ageGapHours != null ? (
                <div>Age Gap (Created → Keel Seen): {trueAge.ageGapHours}h</div>
              ) : null}
              <div>Age Bucket: {trueAge.bucket}</div>
            </div>
          </div>

          <div className="v1-panel" style={{ marginBottom: 0 }}>
            <h2>Run-State Model</h2>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span className={"v1-phase v1-p-" + runState.phase}>{runState.phaseLabel}</span>
              <span style={{ fontWeight: 700 }}>Leg {runState.legCount || "N/A"}</span>
            </div>
            <div className="v1-muted" style={{ display: "grid", gap: 4 }}>
              <div>Current MCap: {usd(runState.currentMcap ?? t.mcap)} · ATH: {usd(runState.athMcap)}</div>
              <div>
                Drawdown from ATH: {runState.drawdownFromAthPct != null ? `-${runState.drawdownFromAthPct}%` : "N/A"} ·
                From Swing High: {runState.drawdownFromSwingHighPct != null ? `-${runState.drawdownFromSwingHighPct}%` : "N/A"}
              </div>
              <div>
                Time Since ATH: {runState.hoursSinceAth != null ? `${runState.hoursSinceAth}h` : "N/A"} ·
                Snapshots Analyzed: {runState.snapshotCount}
              </div>
            </div>
          </div>
        </div>

        {/* DEV HISTORY & MC-INDEPENDENT THESIS (INTERACTIVE CLIENT) */}
        <V1DetailActions
          mint={mint}
          initialThesis={thesis}
          initialDev={dev}
          aiEstimate={aiEstimate}
        />

        <V1ResearchSnapshots mint={mint} snapshots={researchSnapshots} strongAt={strongAt} />

        {/* RAW LAYERS BENEATH */}
        <section className="v1-panel">
          <h2>Raw Layers (Supporting Context)</h2>
          <div className="v1-factors" style={{ marginBottom: 12, borderTop: "none", paddingTop: 0 }}>
            <div className="v1-stat"><div className="v1-stat-k">MCap</div><div className="v1-stat-v">{usd(t.mcap)}</div></div>
            <div className="v1-stat"><div className="v1-stat-k">Liq</div><div className="v1-stat-v">{usd(v01.detail.liq)}</div></div>
            <div className="v1-stat"><div className="v1-stat-k">Conf</div><div className="v1-stat-v">{t.confidence != null ? Math.round(t.confidence) : "N/A"}</div></div>
            <div className="v1-stat"><div className="v1-stat-k">Smart</div><div className="v1-stat-v">{v01.smartCount ?? "N/A"}</div></div>
            <div className="v1-stat"><div className="v1-stat-k">KOL</div><div className="v1-stat-v">{v01.kolCount ?? "N/A"}</div></div>
            <div className="v1-stat"><div className="v1-stat-k">Holders</div><div className="v1-stat-v">{v01.detail.holders ?? "Unavailable"}</div></div>
          </div>
          <p className="v1-muted" style={{ margin: "-4px 0 12px" }}>Data quality: {v01.quality.label}</p>

          {v01.detail.chart.length > 0 ? (
            <div style={{ marginBottom: 16 }}>
              <McChart points={v01.detail.chart} lockAt={t.lock?.at ?? null} lockMc={lockMc} />
            </div>
          ) : null}

          <div className="v1-layers-grid" style={{ marginBottom: 0 }}>
            <ForecastAbstention mint={mint}/>
            {v01.proAlert ? <ProAlertCard alert={v01.proAlert} /> : null}
            <PumpThesisCard
              mint={mint}
              initial={v01.pumpTheses}
              configured={Boolean(process.env.PUMPFOMO_API_KEY?.trim())}
            />
          </div>
        </section>

        {/* FULL SNAPSHOTS & MILESTONES */}
        <section className="v1-panel">
          <h2>Snapshots ({v01.snaps.length}) &amp; Milestones ({v01.allMilestones.length})</h2>
          {v01.snaps.length > 0 ? (
            <div className="v1-table-wrap">
              <table className="v1-table">
                <thead>
                  <tr>
                    <th>Time (IST)</th>
                    <th>Kind</th>
                    <th>MCap</th>
                    <th>Conf</th>
                    <th>Holders</th>
                    <th>Smart</th>
                  </tr>
                </thead>
                <tbody>
                  {v01.snaps.slice(0, 25).map((s) => (
                    <tr key={s.id}>
                      <td>{istDateTime(s.at)}</td>
                      <td>{SNAP_KIND_LABEL[s.kind] ?? s.kind}</td>
                      <td>{usd(s.mcap)}</td>
                      <td>{s.conf != null ? Math.round(s.conf) : "N/A"}</td>
                      <td>{s.holders ?? "N/A"}</td>
                      <td>{s.smart ?? "N/A"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="v1-empty"><div className="v1-empty-title">No snapshots yet</div><p className="v1-muted">Snapshots and milestones appear here once this token is recorded by the pipeline.</p></div>
          )}
        </section>
      </div>
    </div>
  );
}

import { CodexLink } from "@/components/ui/codex-link";
