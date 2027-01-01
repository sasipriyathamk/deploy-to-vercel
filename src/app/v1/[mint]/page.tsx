import {Avatar} from "@/components/ui/avatar";
import {Ownership} from "@/components/ui/ownership";
import "../v1.css";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadV1PublicDetail } from "@/lib/v1/public-observations";
import { V1CopyMint, V1DetailActions } from "@/components/v1/v1-detail-client";
import { V1ResearchSnapshots } from "@/components/v1/v1-research-snapshots";
import { listResearchSnapshots } from "@/lib/v1/research-snapshots";
import { ForecastAbstention } from "@/components/ui/forecast-abstention";
import { ProAlertCard } from "@/components/ui/pro-alert-card";
import { PumpThesisCard } from "@/components/ui/pump-thesis-card";
import { SNAP_KIND_LABEL } from "@/lib/ui/snapshots";
import { istDateTime, short, usd } from "@/lib/ui/format";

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
  const data = await loadV1PublicDetail(db, mint);
  if (!data) notFound();

  const {v01,trueAge,dev,thesis,aiEstimate,observation,historicalVerdict}=data;
  const research=await listResearchSnapshots(db,mint).then(items=>({items,available:true})).catch(()=>({items:[],available:false}));
  const strongAt=historicalVerdict.at;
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
            <Avatar src={t.image} label={t.symbol} size={44}/><div className="v1-dtitle">
              <h1>{t.symbol}</h1>
              {t.name ? <span className="v1-dname">{t.name}</span> : null}
            </div>
          </div>
          <div className="v1-dactions">
            <span className="v1-muted">{historicalVerdict.state==="recorded"?"Historical STRONG · "+istDateTime(strongAt)+" IST":historicalVerdict.state==="unavailable"?"Legacy archive unavailable":"No dated legacy STRONG record"}</span>
            <Link href={"/tokens/"+mint} prefetch={false} className="v1-btn">Unified token detail ↗</Link>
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
              <div className="v1-stat-k">Pipzo stored cap</div>
              <div className="v1-stat-v">{usd(t.mcap)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Direct observed cap</div>
              <div className="v1-stat-v">{usd(observation?.quote?.mc)}</div>
            </div>
            <div className="v1-dstat">
              <div className="v1-stat-k">Evidence</div>
              <div className="v1-stat-v">{observation?.evidence??"Unavailable"}</div>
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

        <section className="v1-panel" aria-label="Canonical observation evidence"><div className="v1-section-head"><h2>Observed condition</h2><span className="v1-muted">{observation?.label??"Unavailable"} · descriptive only</span></div><p>{observation?.reason??"Independent direct receipt read unavailable; current state unknown."}</p><div className="v1-muted" style={{display:"grid",gap:6}}><div>{observation?.quote?<>Keel direct {observation.quote.source} · {observation.quote.dex} · marketCap · observed {istDateTime(observation.quote.observed)} IST · received {istDateTime(observation.quote.received)} IST</>:"No verified direct source/clock available."}</div><div>Direct cap {usd(observation?.quote?.mc)} · liquidity {usd(observation?.quote?.liq)} · sample peak {usd(observation?.sampledPeak)} · sample drawdown {observation?.sampledDrawdown==null?"Unknown":observation.sampledDrawdown.toFixed(1)+"%"}</div><div>{observation?.comparisonIssue??"Same-pool direct receipt context; not the provenance of the Pipzo stored headline."}</div><div>Old Pipzo/Keel history lacks comparable pool/cap-origin clocks. Legacy waves, ATH, running state and gain ratios withheld; absence of evidence is not a negative outcome.</div></div><Link prefetch={false} href={"/tokens/"+mint} className="v1-btn v1-btn-ghost">Canonical Token Intelligence →</Link></section>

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

          <div className="v1-panel" style={{marginBottom:0}}><h2>Historical engine record</h2><p>{historicalVerdict.state==="recorded"?"Stored STRONG archive entry · "+istDateTime(strongAt)+" IST":historicalVerdict.state==="unavailable"?"Archive read unavailable; no verdict inferred.":"No dated legacy STRONG entry retained."}</p><p className="v1-muted">Historical only; not a current verdict, outcome forecast or entry signal. Internal archive engine remains unchanged.</p></div>
        </div>

        {/* DEV HISTORY & MC-INDEPENDENT THESIS (INTERACTIVE CLIENT) */}
        <V1DetailActions
          mint={mint}
          initialThesis={thesis}
          initialDev={dev}
          aiEstimate={aiEstimate}
        />

        <V1ResearchSnapshots mint={mint} snapshots={research.items} snapshotsAvailable={research.available} strongAt={strongAt} historicalStatus={historicalVerdict.state}/>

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
          <p className="v1-muted" style={{ margin: "-4px 0 12px" }}>Legacy token-clock summary: {v01.legacyQuality.label} (not verified individual market-field freshness)</p>

          <p className="v1-muted">Pipzo stored cap and liquidity are contextual values with unverified individual receipt lineage. Mixed-source price chart not used for current phase, wave or gain. See canonical evidence for direct observations.</p>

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
          <h2>Archived snapshots ({v01.snaps.length}) &amp; milestones ({v01.allMilestones.length})</h2>
          <p className="v1-muted">Retained historical rows, not verified current chronology or comparable returns.</p>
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
