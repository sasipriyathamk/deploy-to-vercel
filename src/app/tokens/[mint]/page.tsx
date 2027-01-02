import {ModelNavigation} from "@/components/ui/model-navigation";
import {loadLifecycleResearch} from "@/lib/lifecycle-research/store";
import {LifecycleResearchPanel} from "@/components/ui/lifecycle-research";
import { graduationForMint } from "@/lib/graduation/watch";
import { GraduationDetail } from "@/components/ui/graduation-watch";
import {TokenEntrySummary} from "@/components/ui/token-entry-summary";
import {entryForMint,inbox} from "@/lib/signals/store";
import { recoveryJoin, recoveryProjection, type Recovery } from "@/lib/recovery";
import { WalletBuyHistoryCard } from "@/components/phase3/wallet-buy-history";
import { loadWalletBuyHistory,walletHistoryDays,walletHistoryPage } from "@/lib/ui/wallet-participation";
import { MarketEvidenceCard } from "@/components/phase3/market-evidence-card";
import { ResearchOverview } from "@/components/phase3/research-desk";
import { loadResearchToken } from "@/lib/ui/research-desk";
import { SmartObservationCard } from "@/components/phase3/smart-observations";
import { loadSmartObservations } from "@/lib/ui/smart-observations";
import { DetailAnchor } from "@/components/ui/detail-anchor";
import { detailView, quoteState } from "@/lib/ui/reading";
import {Ownership} from "@/components/ui/ownership";
import { TokenResearchBrief } from "@/components/ui/token-research-brief";
import { PumpThesisCard } from "@/components/ui/pump-thesis-card";
import { readSupplementalAi } from "@/lib/research/ai-worker";
import { loadPumpTheses } from "@/lib/research/pump-theses";
import { TokenResearchWorkspace } from "@/components/ui/token-research-workspace";
import { buildQualitativeWorkspace,loadThesisReceipts } from "@/lib/research/qualitative";
import { readResearchEvidence } from "@/lib/research/collection";


import { BuyerQualityCard } from "@/components/ui/buyer-quality-card";
import { loadBuyerQuality } from "@/lib/buyer-quality/read";
import { loadProAlert } from "@/lib/pro-alerts/store";
import { ProAlertCard } from "@/components/ui/pro-alert-card";
import { ForecastAbstention } from "@/components/ui/forecast-abstention";
import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { asRows,asNumber } from "@/lib/db/rows";
import { getDb } from "@/lib/db/index";
import { loadTokenDetail } from "@/lib/ui/data";
import { readWaveEvidence } from "@/lib/lifecycle/wave-evidence";
import { WaveEvidencePanel } from "@/components/ui/wave-evidence";
import { loadSnapshots, SNAP_KIND_LABEL, snapshotTiming, type SnapRow } from "@/lib/ui/snapshots";
import { isSolanaAddress } from "@/lib/logic/address";
import { ago, gainPct, istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import {MintCopy} from "@/components/ui/mint-copy";
import { ConfBadge, GainPill, Stat, Tag, TokenLinks, XBadge } from "@/components/ui/bits";
import { McChart } from "@/components/ui/mc-chart";
import { SortTable, type SortCol, type SortRow } from "@/components/ui/sort-table";
import { loadSocialReport } from "@/lib/social-research/store";
import { loadSocial } from "@/lib/socials/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MILESTONE: Record<string, string> = {
  first_seen: "First seen", conf80_lock: "Conf80 lock", new_peak: "New peak", gain_2x: "Hit 2x", gain_3x: "Hit 3x", gain_5x: "Hit 5x",
};
const SNAP_COLS: SortCol[] = [
  { label: "Snapshot (IST)", sort: "num" },
  ...["Conf", "Safety", "Mom", "Flow", "Liq", "Holders", "Bundler", "Top10", "Insiders", "Dev", "KOL", "Smart", "1h move", "Vol/MC", "MC"].map((label): SortCol => ({ label, cls: "r", sort: "num" })),
];
const n0 = (v: number | null) => (v == null ? "—" : String(Math.round(v)));
const pc = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
const label = (k: string) => MILESTONE[k] ?? k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  return { title: `Keel · ${short(mint)}` };
}


export default async function TokenPage({params,searchParams}:{
  params: Promise<{mint:string}>;
  searchParams: Promise<{view?:string;walletWindow?:string;walletPage?:string}>;
}) {
  const {mint}=await params;
  if (!isSolanaAddress(mint)) notFound();
  const sp=await searchParams;
  const view=detailView(sp.view),walletDays=walletHistoryDays(sp.walletWindow),walletPage=walletHistoryPage(sp.walletPage);
  const evidence=view==="evidence", timeline=view==="timeline", overview=view==="overview";
  const db=await getDb();
  const [d,wave,graduation,snaps,report,social,proAlert,quality,research,receipts,pump,recovered]=await Promise.all([
    loadTokenDetail(db,mint,true,false,false),
    readWaveEvidence(db,mint),
    overview||timeline?graduationForMint(db,mint).catch(()=>null):null,
    timeline ? loadSnapshots(db,mint).catch(()=>null) : [],
    timeline ? null : loadSocialReport(db,mint).catch(()=>null),
    evidence ? loadSocial(db,mint).catch(()=>null) : null,
    evidence ? loadProAlert(db,mint).catch(()=>null) : null,
    evidence ? loadBuyerQuality(db,mint).catch(()=>null) : null,
    evidence ? readResearchEvidence(db,mint).catch(()=>[]) : [],
    evidence ? loadThesisReceipts(db,mint).catch(()=>null) : null,
    evidence ? loadPumpTheses(db,mint).catch(()=>null) : null,
    evidence ? db.execute(sql`SELECT ${sql.raw(recoveryProjection)}
      FROM tokens t LEFT JOIN conf80_locks c ON c.mint=t.mint
      ${sql.raw(recoveryJoin)} WHERE t.mint=${mint} AND recovered.field IS NOT NULL`)
      .then(rows => asRows<Recovery>(rows)).catch(()=>null) : []
  ]);
  if (!d) notFound();
  const t = d.item;
  const life=wave.evidence?.life??null;
  const entryNow=Date.now();
  const [incidentsRes, smartObservations, walletHistory, researchObservation,entryAssessment,entryAlerts,lifecycleResearch] = await Promise.all([
    db.execute(sql`SELECT observed_at,source,reason,price_usd,mcap_usd,baseline_mcap FROM market_quote_quarantine WHERE mint=${mint} ORDER BY observed_at DESC LIMIT 5`),
    overview ? loadSmartObservations(db,mint,{seenAt:t.seenAt,lockAt:t.lock?.at??null,lockMc:t.lock?.entry??null}).catch(()=>null) : null,
    evidence ? loadWalletBuyHistory(db,mint,walletDays,walletPage).catch(()=>null) : null,
    overview ? loadResearchToken(db,mint).catch(()=>null) : null,
    overview ? entryForMint(db,mint,entryNow).catch(()=>null) : null,
    overview ? inbox(db,mint).catch(()=>null) : null,
    overview||timeline ? loadLifecycleResearch(db,mint).catch(()=>null) : null,
  ]);
  const incidents=asRows<{observed_at:string;source:string;reason:string;price_usd:unknown;mcap_usd:unknown;baseline_mcap:unknown}>(incidentsRes);
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const supplementalAi=research[0]?.ai??(pump?.savedAt?await readSupplementalAi(db,mint).catch(()=>null):null);
  const workspace=receipts && buildQualitativeWorkspace(mint,receipts.items,social,report,t.lock?.at??null,now);
  const lockSnap = snaps?.find((x) => x.kind === "lock") ?? null;
  const lockMc = t.lock?.entry ?? null;
  const lockMcDiff = t.lock?.entry != null && t.lock.entry > 0 && lockSnap?.mcap != null && Math.abs(lockSnap.mcap / t.lock.entry - 1) > 0.01;
  const milestones = (life?.milestones ?? []).slice(-14).reverse().map(m=>({...m,toNowPct:t.mcap!=null&&m.mcapUsd!=null&&m.mcapUsd>0?(t.mcap/m.mcapUsd-1)*100:null}));
  const quote=t.priceTimeUnknown ? "Price timestamp unknown" : quoteState(t.mcap,t.priceAt,now);
  const tokenPath="/tokens/"+mint;
  const canonicalReceipt=d.storedClockEvidence?.receipt, datedGain=d.storedClockEvidence?.lockGain, exactPeakClock=d.storedClockEvidence?.peakMcapAt;
  const marketClock=d.marketPriceClockAt!=null&&d.marketPriceClockAt>0&&d.marketPriceClockAt<=now?istDateTime(d.marketPriceClockAt)+" IST":"Unknown";
  return (
    <Shell current={null}>
      <DetailAnchor view={view}/>

      <div className="k-detail keel-terminal-detail">
      <div className="k-path"><Link href="/" prefetch={false}>← Running now</Link>
      <span data-good={quote==="Recent quote"}>{quote}{!t.priceTimeUnknown && t.priceAt && t.priceAt<=now ? " · "+istDateTime(t.priceAt)+" IST":""}</span></div>
      <section className="card hero">
        <div className="hero-id">
          <Avatar src={t.image} label={t.symbol||t.name||mint} size={56} />
          <div>
            <h1>{t.symbol} <span className="nm">{t.name ?? ""}</span></h1>
            <div className="hero-tags">
              <ConfBadge conf={t.confidence} title="Current confidence" />
              {t.lock ? <Tag kind="lock">Locked {t.lock.conf}</Tag> : null}
              {t.intel ? <Tag kind="intel">Keel Intel</Tag> : null}
              {t.graduated ? <Tag kind="grad">Graduated</Tag> : d.preGrad ? <Tag kind="muted">Pre-grad at lock</Tag> : null}
              {life ? <Tag kind={life.lifecycleStage === "dead" ? "dead" : "muted"}>{life.stageLabel}{wave.status!=="current"?" (stored)":""}</Tag> : null}
              </div><div className="terminal-identity-actions"><MintCopy mint={t.mint}/><span className="ext"><TokenLinks mint={t.mint} /></span>
            </div>
          </div>
        </div>
        <div className="hero-mc">
          <span className="terminal-hero-label">Current market cap</span><span className="big-num">{usd(t.mcap)}</span>
          <span className="hero-sub"><GainPill x={t.nowX} big /> <span className="dim">{t.basis === "lock" ? "since lock" : t.basis === "intel" ? "since Intel entry" : t.basis === "seen" ? "since first seen" : "No ratio basis"} · stored ratio</span></span>
        </div>
        <div className="terminal-hero-facts">
          <Stat label="Canonical receipt cap" value={usd(canonicalReceipt?.trueMcap)} sub={canonicalReceipt?`${canonicalReceipt.source} · ${canonicalReceipt.freshness} · ${istDateTime(canonicalReceipt.observedAt)} IST`:"Unverified · no canonical receipt"}/>
          <Stat label={t.basis==="lock"?"Frozen entry cap":t.basis==="intel"?"Intel entry cap":t.basis==="seen"?"First-seen cap":"Entry basis"} value={usd(t.baseMcap)} sub={t.basis==="lock"&&t.lock?istDateTime(t.lock.at)+" IST · frozen lock":t.basis?"Stored baseline · see evidence":"Unavailable"}/>
          <Stat label="Stored lock peak cap" value={usd(t.lock?.peak)} sub={t.lock?.peak!=null&&t.lock.peak>0&&exactPeakClock?"Observed "+istDateTime(exactPeakClock)+" IST":"Exact peak clock unknown"}/>
          <Stat label="Dated lock gain" value={datedGain?.gainPct==null?"Unknown":`${datedGain.gainPct.toFixed(1)}%`} sub={datedGain?.at?`${datedGain.basis} · ${istDateTime(datedGain.at)} IST`:"No dated gain basis"}/>
        </div>
      </section>

      <nav className="k-tabs" aria-label="Token sections">
        {(["overview","timeline","evidence"] as const).map(key=><Link prefetch={false} aria-current={view===key?"page":undefined} key={key} href={key==="overview"?tokenPath:tokenPath+"?view="+key}>{key==="evidence"?"FOMO & buys":key==="timeline"?"Timeline":"Overview"}</Link>)}
      </nav>
      <ModelNavigation mint={mint} active="token"/>
      {incidents.length>0&&<section className="card pad" role="status" style={{border:"1px solid #eab308",background:"#eab3080c"}}><div className="sec-h"><h2>⚠ Market data integrity</h2><span className="dim">Rejected observations</span></div><p>One or more price readings could not be verified. These observations are retained for audit, not used as valid gains, peaks or milestones. Other readings may still be incomplete.</p><details><summary>View rejected readings ({incidents.length} recent)</summary>{incidents.map(r=><p key={r.observed_at+r.source}><b>{istDateTime(Date.parse(r.observed_at))} IST</b> · {r.source} · {r.reason.replaceAll("_"," ")} · reported MC {usd(asNumber(r.mcap_usd))} · prior MC {usd(asNumber(r.baseline_mcap))}</p>)}</details></section>}

      {(overview||timeline)&&<LifecycleResearchPanel data={lifecycleResearch} mint={mint} anchors={[
        ...(lifecycleResearch?.discovery?[{...lifecycleResearch.discovery,title:"First discovery quote",note:"Recorded market quote"}]:lifecycleResearch?.first?[{at:lifecycleResearch.first.at,mc:lifecycleResearch.first.mc,title:"First available rank snapshot",note:"Not necessarily first seen"}]:[]),
        ...(t.lock?[{at:t.lock.at,mc:t.lock.entry,title:"Actual KEEL lock",note:"Frozen lock · confidence "+t.lock.conf}]:[]),
        ...(lifecycleResearch?.alert?[{at:lifecycleResearch.alert.at,mc:lifecycleResearch.alert.mc,title:"Actual entry alert",note:"Real KEEL signal"}]:[]),
        ...(exactPeakClock&&t.lock?.peak?[{at:exactPeakClock,mc:t.lock.peak,title:"Recorded peak after lock",note:"Historical outcome"}]:[])
      ]}/>}
      {overview && <>
        <details className="card pad k-fold"><summary>Existing entry score &amp; market chart</summary>
        <TokenEntrySummary entry={entryAssessment} signals={entryAlerts} now={now} mint={mint}/>
        <div className="k-over">
        <section className="card pad">
          <div className="sec-h"><h2>Market cap</h2><span className="dim">{d.chart.length} stored snapshots{d.chart.length ? ` · ${istTime(d.chart[0]!.t)}–${istTime(d.chart[d.chart.length - 1]!.t)} IST` : ""}</span></div>
          <div className="terminal-chart-metrics"><Stat label="Stored liquidity" value={usd(d.liq)}/><Stat label="Market volume · 1h" value={usd(d.volH1)} sub={`${d.buysH1 ?? "—"} market buys · ${d.sellsH1 ?? "—"} market sells`}/><Stat label="Stored peak ratio" value={xs(t.peakX)} sub={`${t.basis==="lock"?"Since lock":t.basis==="intel"?"Since Intel entry":t.basis==="seen"?"Since first seen":"Unknown basis"} · ratio not tied to an exact peak observation clock`} toneX={t.peakX}/></div>
          <McChart points={d.chart} lockAt={t.lock?.at ?? null} lockMc={t.lock?.entry ?? null} />
        </section>

        <aside className="card pad k-read">
          <span className="k-eyebrow">Market context</span>
          <h2>{life?.stageLabel ?? (t.lock?"Locked":t.intel?"Intel":"Under observation")}</h2>
          <p>{quote!=="Recent quote"?"Check the quote time before comparing market moves.":d.liq==null?"Liquidity is unverified.":t.lock?"The stored headline ratio uses the frozen lock cap; dated gain has its own recorded basis and time.":"No lock yet. The baseline is shown beside the market cap."}</p>
          <dl className="kv">
            <dt>First seen</dt><dd>{t.seenAt?ago(t.seenAt,now)+" ago":"Unknown"}</dd>
            <dt>Provider market buys / sells · 1h</dt><dd>{d.buysH1??"—"} / {d.sellsH1??"—"}</dd>
            <dt>Token price clock</dt><dd>{marketClock}</dd>
            <dt>Record MC</dt><dd>{usd(d.athMcap)}</dd>
          </dl>
          <p className="dim">Stored provider market flow, not tracked-wallet buys. Individual flow observation time is not recorded separately; token price clock is shown for context only.</p>
          <Link href={tokenPath+"?view=evidence#tracked-wallet-buys"} prefetch={false}>Inspect tracked wallet evidence →</Link>
        </aside></div></details>
        <details className="card pad k-fold"><summary>Existing graduation &amp; wave diagnostics</summary>
        {graduation&&<GraduationDetail item={graduation} now={now}/>}
        <WaveEvidencePanel read={wave} now={now} mint={mint} compact/></details>
        <details className="card pad k-fold terminal-diagnostics"><summary>Advanced market evidence &amp; lifecycle observations</summary>
        <ResearchOverview data={researchObservation}/>
        <SmartObservationCard data={smartObservations}/>
        <MarketEvidenceCard token={t} research={researchObservation?.observation??null} now={now} stored={d.storedClockEvidence}/>
        <details><summary>Forecast policy · no live probability</summary><ForecastAbstention mint={mint}/></details>
        </details>

      </>}
      {timeline && <div id="market-history">
        {graduation&&<GraduationDetail item={graduation} now={now}/>}
        <WaveEvidencePanel read={wave} now={now} mint={mint}/>
        <div className="k-path"><Link href={"/research/history?mint="+mint} prefetch={false}>Historical research ↗</Link>
        </div>
      <div className="two">
        <section className="card pad">
          <div className="sec-h"><h2>Lock</h2></div>
          {t.lock ? (
            <dl className="kv">
              <dt>Locked</dt><dd>{istDateTime(t.lock.at)} IST</dd>
              <dt>Confidence at lock</dt><dd><ConfBadge conf={t.lock.conf} /></dd>
              <dt>Frozen entry MC</dt><dd>{usd(t.lock.entry)}</dd>
              <dt>Stored lock peak cap</dt><dd>{usd(t.lock.peak)} <small className="dim">{t.lock.peak!=null&&t.lock.peak>0&&exactPeakClock?"Observed "+istDateTime(exactPeakClock)+" IST":"Exact peak clock unknown"}</small></dd>
              <dt>Stored peak ratio</dt><dd><XBadge x={t.peakX}/> <small className="dim">Ratio not tied to an exact peak observation clock</small></dd>
              <dt>Recorded 2× milestone</dt><dd>{d.lockHit2xAt ? `${istDateTime(d.lockHit2xAt)} IST` : t.lock.hit2x ? "Recorded · time unavailable" : "No recorded milestone"}</dd>
              <dt>Now</dt><dd>{usd(t.mcap)} <GainPill x={t.nowX} /></dd>
              {t.intel ? (<><dt>Keel Intel</dt><dd>{istDateTime(t.intel.at)} IST · {usd(t.intel.entry)}</dd></>) : null}
            </dl>
          ) : (
            <p className="dim">Not locked. {t.intel ? `Keel Intel entry ${istDateTime(t.intel.at)} IST at ${usd(t.intel.entry)}.` : ""}</p>
          )}
          {life?.thesis ? <p className="thesis">{life.thesis}</p> : null}
        </section>
        <section className="card pad">
          <div className="sec-h"><h2>Milestones</h2><span className="dim">{life ? `${life.archetypeLabel} · ${life.waveCount} wave${life.waveCount === 1 ? "" : "s"}` : ""}</span></div>
          {milestones.length ? (
            <ol className="tl">
              {milestones.map((m, i) => (
                <li key={`${m.kind}-${m.at}-${i}`}>
                  <span className={`tl-dot k-${m.kind}`} />
                  <span className="tl-body">
                    <b>{label(m.kind)}</b>
                    <span className="dim">{istDateTime(Date.parse(m.at))} IST{m.confidence != null ? ` · conf ${m.confidence}` : ""}</span>
                  </span>
                  <span className="tl-mc">{usd(m.mcapUsd)}{m.toNowPct != null ? <small className={m.toNowPct >= 0 ? "up" : "down"}> → now {m.toNowPct >= 0 ? "+" : ""}{m.toNowPct.toFixed(0)}%</small> : null}</span>
                </li>
              ))}
            </ol>
          ) : <p className="dim">No milestones recorded.</p>}
        </section>
      </div>

      {snaps ? <>
      <section className="card pad">
        <div className="sec-h"><h2>Snapshots</h2><span className="dim">{snaps.length} stored · {lockSnap ? "lock-related row highlighted · MC fetch time shown · multiples vs frozen entry" : "no lock snapshot"}</span></div>
        {snaps.length ? (
          <div className="tbl-wrap">
            <SortTable wrap={null} className="tbl snaps" cols={SNAP_COLS} rows={snaps.map((s): SortRow => ({
              key: String(s.id),
              cls: s.kind === "lock" ? "lock" : undefined,
              cc: [undefined, ...Array(14).fill("num"), "num"],
              cells: [
                <><b>{SNAP_KIND_LABEL[s.kind] ?? s.kind}</b> <small>{snapshotTiming(s)}</small></>,
                n0(s.conf), n0(s.safety), n0(s.momentum), n0(s.flow), usd(s.liq), n0(s.holders), pc(s.bundler), pc(s.top10), pc(s.insiders), pc(s.dev), n0(s.kol), n0(s.smart),
                s.chgH1 == null ? "—" : <span className={s.chgH1 >= 0 ? "up" : "down"}>{`${s.chgH1 >= 0 ? "+" : "−"}${Math.abs(s.chgH1).toFixed(0)}%`}</span>,
                s.volMc == null ? "—" : s.volMc.toFixed(2),
                <>{usd(s.mcap)}{s.kind !== "lock" && lockMc && s.mcap && s.marketAt && t.lock?.at && s.marketAt > t.lock.at ? <small> {xs(s.mcap / lockMc)}</small> : null}</>,
              ],
              sv: [s.at, s.conf, s.safety, s.momentum, s.flow, s.liq, s.holders, s.bundler, s.top10, s.insiders, s.dev, s.kol, s.smart, s.chgH1, s.volMc, s.mcap],
            }))} />
          </div>
        ) : <p className="dim">No snapshots stored for this token.</p>}
        <p className="snap-note dim">Values are exactly as stored at each capture. “—” means the field was not captured. Snapshot multiples use the frozen entry MC when available.</p>
        {lockMcDiff && <p className="snap-note dim" role="status">The stored lock snapshot MC ({usd(lockSnap?.mcap)}) differs from the frozen entry MC ({usd(t.lock?.entry)}). Both original observations are retained; this is not a new price or a revised lock.</p>}
      </section>
      </> : <p role="status">Snapshots could not be loaded.</p>}
      </div>}
      {evidence && <>
        <WalletBuyHistoryCard mint={mint} data={walletHistory} days={walletDays} page={walletPage} firstSource={d.sniperWallet}/>
        {recovered == null ? <p role="status">Stored evidence unavailable.</p> : recovered.length > 0 && (
          <section className="card pad">
            <h2>Stored observations</h2>
            <p className="dim">Only at_lock readings fall within the 15 minutes before or at lock. Later readings are context only. Historical caps may include FDV.</p>
            {recovered.map(r => <p key={r.field}>
              <strong>{label(r.field)}</strong>{" "}
              {r.value == null ? "Missing" : <>
                {r.field.endsWith("_usd") ? "$" : ""}{Number(r.value).toLocaleString("en-US",{maximumSignificantDigits:7})}
                <br/><small className="dim">recovered ({r.source}, {istDateTime(Date.parse(r.observed_at!))} IST, {r.class ?? "no lock"})</small>
              </>}
            </p>)}
          </section>
        )}
        <details className="card pad k-fold"><summary>Ownership &amp; liquidity · stored diagnostics</summary><Ownership data={d}/></details>
        {receipts && workspace ? <>
      <TokenResearchBrief detail={d} workspace={workspace} research={research[0]??null} quality={quality} available={receipts.available} cacheAt={receipts.cache?.fetchedAt??null} life={life} now={now} walletHistory={walletHistory} walletDays={walletDays} aiOverride={supplementalAi} pumpSavedAt={pump?.savedAt}/>
      <TokenResearchWorkspace workspace={workspace} research={research[0]??null} cacheAt={receipts.cache?.fetchedAt??null} available={receipts.available} lockAt={t.lock?.at??null} aiOverride={supplementalAi}/>
        </> : <p role="status">Research receipts unavailable.</p>}
        <details className="card pad k-fold"><summary>Buyer quality &amp; alerts</summary>
        <BuyerQualityCard data={quality} />
      {proAlert ? <ProAlertCard alert={proAlert} /> : null}
        </details>
        {pump ? <>      <PumpThesisCard key={mint+":"+pump.attemptedAt+":"+pump.status} mint={mint} initial={pump} configured={Boolean(process.env.PUMPFOMO_API_KEY?.trim())}/>
        </> : <p role="status">PumpFomo research unavailable.</p>}
      </>}
      </div>
    </Shell>
  );
}
