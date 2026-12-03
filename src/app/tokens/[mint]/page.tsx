import { ConfidenceBadge } from "@/components/token-confidence";
import { notFound } from "next/navigation";
import { SOURCE_TEXT, isSourceLabel, sourceLabelsOf } from "@/lib/sources/labels";
import { AppNav } from "@/components/app-nav";
import { LifePills, LifeThesis } from "@/components/lifecycle-pills";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtAge, fmtTime, shortAddress, signedPct } from "@/lib/format";
import { loadLifecycle } from "@/lib/lifecycle/sync";
import { sortMilestones } from "@/lib/logic/lifecycle";
import { CAP_TIER_LABEL, SCORE_FACTORS, type CapTier, type ScoreBreakdown } from "@/lib/logic/score";
import { A_PLUS_PATH_LABEL, A_PLUS_REASON_LABEL } from "@/lib/logic/a-plus-catalyst";
import { tokenFromDb } from "@/lib/tokens/table";
import { DataCapture } from "@/components/data-capture";
import { LiveStrip } from "@/components/live-strip";
import { readLive } from "@/lib/live/read";
import { loadCaptureView } from "@/lib/capture/read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function signedPts(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n > 0) return `+${n}`;
  return String(n);
}

function parseBreakdown(raw: Record<string, unknown> | null | undefined): ScoreBreakdown | null {
  const value = raw?.score_breakdown ?? raw?.scoreBreakdown;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const num = (k: string) => {
    const n = row[k];
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  };
  const cap = row.capTier;
  const capTier: CapTier = cap === "low" || cap === "mid" || cap === "high" ? cap : "mid";
  const total = typeof row.total === "number" && Number.isFinite(row.total) ? row.total : num("base");
  return {
    base: num("base") || 50,
    liquidity: num("liquidity"),
    volume: num("volume"),
    buyPressure: num("buyPressure"),
    holders: num("holders"),
    authorities: num("authorities"),
    rugcheck: num("rugcheck"),
    age: num("age"),
    venue: num("venue"),
    drawdown: num("drawdown"),
    postEntry: num("postEntry"),
    capTier,
    total,
  };
}


type Params = { mint: string };

export async function generateMetadata({ params }: { params: Promise<Params> | Params }) {
  const { mint } = await Promise.resolve(params);
  return { title: `Keel · ${shortAddress(mint)}` };
}

export default async function TokenDetail({ params }: { params: Promise<Params> | Params }) {
  const { mint } = await Promise.resolve(params);
  if (!mint || mint.length < 32) notFound();
  const db = await getDb();
  const found = await tokenFromDb(db, mint);
  if (!found) notFound();
  const life = found.row.lifecycle ?? await loadLifecycle(db, mint);
  const r = found.row;
  const lockMc = r.lock?.entryMcapUsd ?? null;
  const kind = (k: string) => k === "first_seen" ? "First seen" : k === "conf80_lock" ? "Conf80 lock" : k === "new_peak" ? "New peak" : k === "dip" ? "Dip" : k === "recovery" ? "Recovery" : k === "dead" ? "Ended / dead" : k;
  const capture = await loadCaptureView(db, mint);
  const liveInitial = (await readLive(db, "token", mint))[0] ?? null;
  const breakdown = parseBreakdown(found.raw);
  const entry = r.confidenceEntry;
  const milestones = sortMilestones(life?.milestones ?? []).map((m) => ({ ...m, label: kind(m.kind) }));
  const duplicateEntry = entry && milestones.some((m) =>
    Date.parse(m.at) === Date.parse(entry.at) && m.confidence === entry.confidence && m.mcapUsd === entry.mcapUsd);
  const timeline = entry && !duplicateEntry ? [
    ...milestones, { kind: "above85", label: "Logged above 85", at: entry.at, confidence: entry.confidence, mcapUsd: entry.mcapUsd, note: null },
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) : milestones;
  const marketScore = typeof found.raw.score === "number" ? found.raw.score : breakdown?.total;

  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><a href="/">Keel</a></div>
          <h1>{r.symbol ?? shortAddress(r.mint)}</h1>
          <p className="k-sub">{r.name ?? shortAddress(r.mint)} · {r.createdAt ? fmtAge(r.createdAt) : "age unknown"}</p>
          {capture.lock ? <p className="k-sub k-decision-line">Locked: {capture.lock.summary}</p> : null}
          {!r.lock && r.ready ? (
            <p className="k-sub k-decision-line">
              {r.ready.passing ? <span className="k-tag warn">Ready, waiting for $11K</span> : <span className="k-tag">Was ready for Conf80</span>}{" "}
              {r.ready.passing
                ? `Passes every Conf80 check except the $11K minimum entry (MC ${r.ready.mcapUsd == null ? "unknown" : `$${(r.ready.mcapUsd / 1000).toFixed(1)}k`}). Ready since ${new Date(r.ready.readyAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })} IST; rechecked every tick and locks as soon as MC reaches $11K with the other checks still passing.`
                : `First ready ${new Date(r.ready.readyAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })} IST; another Conf80 check is not passing right now. It goes back to waiting (same ready time) as soon as they pass again.`}
            </p>
          ) : null}
          {r.multi ? (
            <p className="k-sub k-decision-line">
              <span className="k-tag good multi">Multi Intel ×{r.multi.wallets}</span>{" "}
              {r.multi.wallets} of your tracked wallets bought this token: {r.multi.detail.map((w) => `${w.label}${w.firstBuyAt ? ` (${new Date(w.firstBuyAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })})` : ""}`).join(", ")} IST.
              {" "}It became Multi Intel at {new Date(r.multi.reachedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })} IST. Sells are ignored, and it is a priority label only: it does not change the Conf80 or A+ checks.
            </p>
          ) : null}
        </div>
        <AppNav current="tokens">
          <a className="k-btn" href={`https://dexscreener.com/solana/${r.mint}`} target="_blank" rel="noreferrer">DexScreener</a>
          <a className="k-btn" href={`https://rugcheck.xyz/tokens/${r.mint}`} target="_blank" rel="noreferrer">RugCheck</a>
          <a className="k-btn" href="https://luminos.capital" target="_blank" rel="noreferrer">Luminos</a>
          <a className="k-btn" href={`https://gmgn.ai/sol/token/${r.mint}`} target="_blank" rel="noreferrer">GMGN</a>
        </AppNav>
      </header>

      <LiveStrip mint={r.mint} initial={liveInitial} row={r} />

      <section className="k-life-panel">
        <div className="k-token" style={{ marginBottom: 8 }}>
          {r.imageUrl ? <img src={r.imageUrl} alt="" referrerPolicy="no-referrer" /> : <span className="k-ph" />}
          <div className="k-token-txt">
            <LifePills life={life} />
            <LifeThesis life={life} />
          </div>
        </div>

        <h2>Lifecycle &amp; Memory</h2>
        <dl className="k-grid">
          <div><dt>Entry MC (lock)</dt><dd>{compactUsd(lockMc)}</dd></div>
          <div><dt>Ended</dt><dd>{life?.endedAt ? fmtTime(life.endedAt) : "—"}</dd></div>
          <div><dt>Waves / recoveries</dt><dd>{life ? `${life.waveCount} · ${life.dipRecoveries}` : "—"}</dd></div>
          <div><dt>Worst dip survived</dt><dd>{life?.maxDrawdownSurvivedPct != null ? `−${life.maxDrawdownSurvivedPct.toFixed(0)}%` : "—"}</dd></div>
        </dl>

        {breakdown ? (
          <>
            <h3>Score breakdown</h3>
            <p className="k-score-sum">{CAP_TIER_LABEL[breakdown.capTier]} · Market score {marketScore ?? "—"}</p>
            <dl className="k-grid k-score-grid">
              <div><dt>Base</dt><dd>{signedPts(breakdown.base)}</dd></div>
              {SCORE_FACTORS.map((f) => (
                <div key={f.key}><dt>{f.label}</dt><dd>{signedPts(breakdown[f.key])}</dd></div>
              ))}
            </dl>
          </>
        ) : null}

        {r.aPlus ? (
          <>
            <h3>A+ Catalyst</h3>
            <p className="k-score-sum">
              {r.aPlus.qualified ? (
                <><span className="k-pill aplus">A+</span> Qualified · {r.aPlus.path ? A_PLUS_PATH_LABEL[r.aPlus.path] : "—"}</>
              ) : (
                <>Not qualified{r.aPlus.path ? ` · ${A_PLUS_PATH_LABEL[r.aPlus.path]} trigger only` : ""}</>
              )}
            </p>
            <dl className="k-grid">
              <div><dt>Liq/MC</dt><dd>{r.aPlus.metrics.liqMcPct == null ? "—" : `${r.aPlus.metrics.liqMcPct.toFixed(1)}%`}</dd></div>
              <div><dt>1h Vol/MC</dt><dd>{r.aPlus.metrics.volMc == null ? "—" : r.aPlus.metrics.volMc.toFixed(2)}</dd></div>
              <div><dt>Buy pressure</dt><dd>{r.aPlus.metrics.buyPressurePct == null ? "—" : `${r.aPlus.metrics.buyPressurePct.toFixed(0)}%`}</dd></div>
              <div><dt>Safety</dt><dd>{r.aPlus.metrics.safety ?? "—"}</dd></div>
              <div><dt>Top-10</dt><dd>{r.aPlus.metrics.top10Pct == null ? "—" : `${r.aPlus.metrics.top10Pct.toFixed(1)}%`}</dd></div>
              <div><dt>Pair age</dt><dd>{r.aPlus.metrics.pairAgeHours == null ? "—" : `${r.aPlus.metrics.pairAgeHours.toFixed(1)}h`}</dd></div>
              <div><dt>1h change</dt><dd>{signedPct(r.aPlus.metrics.priceChange1hPct)}</dd></div>
            </dl>
            {r.aPlus.failReasons.length > 0 ? (
              <ul className="k-aplus-reasons">
                {r.aPlus.failReasons.map((reason) => (
                  <li key={reason}>{A_PLUS_REASON_LABEL[reason] ?? reason}</li>
                ))}
              </ul>
            ) : (
              <p className="k-dim">All floor and catalyst checks passed.</p>
            )}
          </>
        ) : null}

        <h3>Discovered via</h3>
        <dl className="k-grid">
          <div><dt>Wallet</dt><dd>{r.sourceLabel || (typeof found.raw.sniper_wallet === "string" ? shortAddress(found.raw.sniper_wallet) : "—")}</dd></div>
          <div><dt>Address</dt><dd className="k-mono">{typeof found.raw.sniper_wallet === "string" ? found.raw.sniper_wallet : "—"}</dd></div>
          <div><dt>Brought in by</dt><dd>{isSourceLabel(found.raw.discovery_source) ? SOURCE_TEXT[found.raw.discovery_source] : typeof found.raw.sniper_wallet === "string" ? "Tracked wallet" : "—"}</dd></div>
          <div><dt>Listed by</dt><dd>{sourceLabelsOf(found.raw.discovery_sources).length ? sourceLabelsOf(found.raw.discovery_sources).map((x) => <span key={x} className={`k-pill k-src${x === found.raw.discovery_source ? " k-src-first" : ""}`} style={{ marginRight: 4 }}>{SOURCE_TEXT[x]}</span>) : "No extra source"}</dd></div>
        </dl>

        <h3>Two-sided flow</h3>
        <dl className="k-grid">
          <div><dt>Tape</dt><dd>{life?.flowLabel ?? "—"}</dd></div>
          <div><dt>Vol wake-up</dt><dd>{life?.volWakeup && life.volWakeupX != null ? `${life.volWakeupX.toFixed(1)}×` : "—"}</dd></div>
        </dl>

        <h3>Milestones (IST)</h3>
        <p className="k-dim">Each event shows the confidence and market cap recorded at that time. The live peak above uses post-lock candle highs.</p>
        {timeline.length > 0 ? (
          <ol className="k-tl">
            {timeline.map((m, i) => (
              <li key={`${m.kind}-${m.at}-${i}`}>
                <time>{fmtTime(m.at)}</time>
                <div>
                  <b>{m.label}</b>
                  {m.note && m.kind !== "conf80_lock" && m.kind !== "first_seen" ? ` · ${m.note}` : ""}
                  {m.confidence != null && <> · <ConfidenceBadge value={m.confidence} /></>}
                  {m.mcapUsd != null ? ` · ${compactUsd(m.mcapUsd)}` : ""}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="k-dim">No lifecycle memory recorded yet.</p>
        )}
      </section>

      <DataCapture mint={r.mint} view={capture} />
    </div>
  );
}

