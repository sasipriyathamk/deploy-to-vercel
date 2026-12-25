import "../v1.css";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV1TokenDetail } from "@/lib/v1/data";
import { V1DetailActions } from "@/components/v1/v1-detail-client";
import { V1ResearchSnapshots } from "@/components/v1/v1-research-snapshots";
import { listResearchSnapshots } from "@/lib/v1/research-snapshots";
import { sql } from "drizzle-orm";
import { asDate, asRows } from "@/lib/db/rows";
import { ForecastCard } from "@/components/ui/forecast-card";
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
  const data = await loadV1TokenDetail(db, mint);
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
        <header className="v1-header">
          <div className="v1-brand">
            <Link href="/v1" className="v1-btn">← V1 Feed</Link>
            <h1>{t.symbol}</h1>
            <span className="v1-muted">{t.name ?? short(mint)}</span>
            <span className={"v1-verdict v1-v-" + combined.verdict}>
              {combined.verdict} · {combined.score}/100
            </span>
          </div>
          <div className="v1-nav">
            <Link href={"/v01/" + mint} className="v1-btn">V0.1 View</Link>
            <a
              href={"https://dexscreener.com/solana/" + mint}
              target="_blank"
              rel="noreferrer"
              className="v1-btn"
            >
              DexScreener
            </a>
          </div>
        </header>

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
                {trueAge.keelSeenAt ? istDateTime(trueAge.keelSeenAt) : "—"}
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
              <span style={{ fontWeight: 700 }}>Leg {runState.legCount || "—"}</span>
            </div>
            <div className="v1-muted" style={{ display: "grid", gap: 4 }}>
              <div>Current MCap: {usd(runState.currentMcap ?? t.mcap)} · ATH: {usd(runState.athMcap)}</div>
              <div>
                Drawdown from ATH: {runState.drawdownFromAthPct != null ? `-${runState.drawdownFromAthPct}%` : "—"} ·
                From Swing High: {runState.drawdownFromSwingHighPct != null ? `-${runState.drawdownFromSwingHighPct}%` : "—"}
              </div>
              <div>
                Time Since ATH: {runState.hoursSinceAth != null ? `${runState.hoursSinceAth}h` : "—"} ·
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
          <div className="v1-raw-strip" style={{ borderTop: "none", paddingTop: 0, marginBottom: 12 }}>
            <span>MCap: {usd(t.mcap)}</span>
            <span>Liq: {usd(v01.detail.liq)}</span>
            <span>Conf: {t.confidence != null ? Math.round(t.confidence) : "—"}</span>
            <span>Smart: {v01.smartCount ?? "—"}</span>
            <span>KOL: {v01.kolCount ?? "—"}</span>
            <span>Holders: {v01.detail.holders ?? "—"}</span>
            <span>NowX: {xs(t.nowX)}</span>
            <span>PeakX: {xs(t.peakX)}</span>
            <span>Data Quality: {v01.quality.label}</span>
          </div>

          {v01.detail.chart.length > 0 ? (
            <div style={{ marginBottom: 16 }}>
              <McChart points={v01.detail.chart} lockAt={t.lock?.at ?? null} lockMc={lockMc} />
            </div>
          ) : null}

          <div className="v1-layers-grid" style={{ marginBottom: 0 }}>
            {v01.forecast ? <ForecastCard forecast={v01.forecast} /> : null}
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
                      <td>{s.conf != null ? Math.round(s.conf) : "—"}</td>
                      <td>{s.holders ?? "—"}</td>
                      <td>{s.smart ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="v1-muted">No snapshots recorded yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}
