import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/db/index";
import { loadTokenDetail } from "@/lib/ui/data";
import { loadLifecycle } from "@/lib/lifecycle/sync";
import { loadSnapshots, SNAP_KIND_LABEL, type SnapRow } from "@/lib/ui/snapshots";
import { isSolanaAddress } from "@/lib/logic/address";
import { ago, gainPct, gmgnWallet, istDateTime, istTime, short, usd, xs } from "@/lib/ui/format";
import { Shell } from "@/components/ui/shell";
import { Avatar } from "@/components/ui/avatar";
import { ConfBadge, ExtLinks, GainPill, Stat, Tag, XBadge } from "@/components/ui/bits";
import { McChart } from "@/components/ui/mc-chart";
import { ThesisPanel } from "@/components/ui/thesis-panel";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MILESTONE: Record<string, string> = {
  first_seen: "First seen", conf80_lock: "Conf80 lock", new_peak: "New peak", gain_2x: "Hit 2x", gain_3x: "Hit 3x", gain_5x: "Hit 5x",
};
const n0 = (v: number | null) => (v == null ? "—" : String(Math.round(v)));
const pc = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
const label = (k: string) => MILESTONE[k] ?? k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  return { title: `Keel · ${short(mint)}` };
}

export default async function TokenPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) notFound();
  const db = await getDb();
  const [d, life, snaps] = await Promise.all([loadTokenDetail(db, mint), loadLifecycle(db, mint), loadSnapshots(db, mint).catch(() => [] as SnapRow[])]);
  if (!d) notFound();
  const t = d.item;
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const lockSnap = snaps.find((x) => x.kind === "lock") ?? null;
  const lockMc = lockSnap?.mcap ?? t.lock?.entry ?? null;
  const milestones = (life?.milestones ?? []).slice(-14).reverse();
  return (
    <Shell current={null} updatedAt={`${istTime(now)} IST`}>
      <Link href="/" className="back">← Tokens</Link>
      <section className="card hero">
        <div className="hero-id">
          <Avatar src={t.image} label={t.symbol} size={64} />
          <div>
            <h1>{t.symbol} <span className="nm">{t.name ?? ""}</span></h1>
            <div className="hero-tags">
              <ConfBadge conf={t.confidence} title="Current confidence" />
              {t.lock ? <Tag kind="lock">Locked {t.lock.conf}</Tag> : null}
              {t.intel ? <Tag kind="intel">Keel Intel</Tag> : null}
              {t.graduated ? <Tag kind="grad">Graduated</Tag> : d.preGrad ? <Tag kind="muted">Pre-grad at lock</Tag> : null}
              {life ? <Tag kind={life.lifecycleStage === "dead" ? "dead" : "muted"}>{life.stageLabel}</Tag> : null}
              <span className="dim mono" title={t.mint}>{short(t.mint)}</span>
            </div>
          </div>
        </div>
        <div className="hero-mc">
          <span className="big-num">{usd(t.mcap)}</span>
          <span className="hero-sub"><GainPill x={t.nowX} big /> <span className="dim">{t.basis === "lock" ? "since lock" : t.basis === "intel" ? "since Intel entry" : t.basis === "seen" ? "since first seen" : ""}</span></span>
          <ExtLinks mint={t.mint} />
        </div>
      </section>

      <section className="stats s8">
        <Stat label="Lock MC" value={usd(t.lock?.entry)} sub={t.lock ? `${istDateTime(t.lock.at)} IST` : "not locked"} />
        <Stat label="Peak since entry" value={xs(t.peakX)} sub={t.lock && d.lockPeakAt ? `at ${istTime(d.lockPeakAt)} IST` : usd(t.baseMcap && t.peakX ? t.baseMcap * t.peakX : null)} toneX={t.peakX} />
        <Stat label="Now vs entry" value={xs(t.nowX)} sub={gainPct(t.nowX)} toneX={t.nowX} />
        <Stat label="Liquidity" value={usd(d.liq)} />
        <Stat label="Vol 1h" value={usd(d.volH1)} sub={d.buysH1 != null ? `${d.buysH1} buys · ${d.sellsH1 ?? 0} sells` : undefined} />
        <Stat label="Holders" value={d.holders ?? "—"} sub={d.top10 != null ? `top 10 hold ${d.top10.toFixed(1)}%` : undefined} />
        <Stat label="First seen" value={usd(d.firstSeenMcap)} sub={`${ago(t.seenAt, now)} ago`} />
        <Stat label="ATH MC" value={usd(d.athMcap)} sub={d.athAt ? `${istDateTime(d.athAt)} IST` : undefined} />
      </section>

      <section className="card pad">
        <div className="sec-h"><h2>Market cap</h2><span className="dim">{d.chart.length} stored snapshots{d.chart.length ? ` · ${istTime(d.chart[0]!.t)}–${istTime(d.chart[d.chart.length - 1]!.t)} IST` : ""}</span></div>
        <McChart points={d.chart} lockAt={t.lock?.at ?? null} lockMc={t.lock?.entry ?? null} />
      </section>

      <div className="two">
        <section className="card pad">
          <div className="sec-h"><h2>Lock</h2></div>
          {t.lock ? (
            <dl className="kv">
              <dt>Locked</dt><dd>{istDateTime(t.lock.at)} IST</dd>
              <dt>Confidence at lock</dt><dd><ConfBadge conf={t.lock.conf} /></dd>
              <dt>Entry MC</dt><dd>{usd(t.lock.entry)}</dd>
              <dt>Peak MC</dt><dd>{usd(t.lock.peak)} <XBadge x={t.peakX} /></dd>
              <dt>Hit 2x</dt><dd>{d.lockHit2xAt ? `${istDateTime(d.lockHit2xAt)} IST` : t.lock.hit2x ? "yes" : "not yet"}</dd>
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

      <section className="card pad">
        <div className="sec-h"><h2>Snapshots</h2><span className="dim">{snaps.length} stored · {lockSnap ? "lock row highlighted, later rows show change vs lock MC" : "no lock snapshot"}</span></div>
        {snaps.length ? (
          <div className="tbl-wrap">
            <table className="tbl snaps">
              <thead><tr>
                <th>Snapshot (IST)</th><th className="r">Conf</th><th className="r">Safety</th><th className="r">Mom</th><th className="r">Flow</th><th className="r">Liq</th><th className="r">Holders</th>
                <th className="r">Bundler</th><th className="r">Top10</th><th className="r">Insiders</th><th className="r">Dev</th><th className="r">KOL</th><th className="r">Smart</th>
                <th className="r">1h move</th><th className="r">Vol/MC</th><th className="r">MC</th>
              </tr></thead>
              <tbody>
                {snaps.map((s) => (
                  <tr key={s.id} className={s.kind === "lock" ? "lock" : ""}>
                    <td><b>{SNAP_KIND_LABEL[s.kind] ?? s.kind}</b> <small>{istDateTime(s.at)}</small></td>
                    <td className="r num">{n0(s.conf)}</td><td className="r num">{n0(s.safety)}</td><td className="r num">{n0(s.momentum)}</td><td className="r num">{n0(s.flow)}</td>
                    <td className="r num">{usd(s.liq)}</td><td className="r num">{n0(s.holders)}</td>
                    <td className="r num">{pc(s.bundler)}</td><td className="r num">{pc(s.top10)}</td><td className="r num">{pc(s.insiders)}</td><td className="r num">{pc(s.dev)}</td>
                    <td className="r num">{n0(s.kol)}</td><td className="r num">{n0(s.smart)}</td>
                    <td className={`r num ${s.chgH1 == null ? "" : s.chgH1 >= 0 ? "up" : "down"}`}>{s.chgH1 == null ? "—" : `${s.chgH1 >= 0 ? "+" : "−"}${Math.abs(s.chgH1).toFixed(0)}%`}</td>
                    <td className="r num">{s.volMc == null ? "—" : s.volMc.toFixed(2)}</td>
                    <td className="r num">{usd(s.mcap)}{s.kind !== "lock" && lockMc && s.mcap && s.at && lockSnap?.at && s.at > lockSnap.at ? <small> {xs(s.mcap / lockMc)}</small> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dim">No snapshots stored for this token.</p>}
        <p className="snap-note dim">Values are exactly as stored at each capture. “—” means the field was not captured.</p>
      </section>

      <ThesisPanel mint={mint} symbol={t.symbol} locked={Boolean(t.lock)} />

      <section className="card pad">
        <div className="sec-h"><h2>Tracked wallet buys</h2><span className="dim">{d.walletBuys.length} wallet{d.walletBuys.length === 1 ? "" : "s"}</span></div>
        {d.walletBuys.length ? (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Wallet</th><th>First buy (IST)</th><th className="r">SOL</th></tr></thead>
              <tbody>
                {d.walletBuys.map((b) => (
                  <tr key={b.wallet}>
                    <td><a href={gmgnWallet(b.wallet)} target="_blank" rel="noreferrer"><b>{b.label}</b> <small className="dim mono">{short(b.wallet)}</small></a>{b.wallet === d.sniperWallet ? <Tag kind="muted">first in</Tag> : null}</td>
                    <td className="dim">{istDateTime(b.at)}</td>
                    <td className="r num">{b.sol != null ? b.sol.toFixed(2) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="dim">No tracked-wallet buys recorded.</p>}
      </section>
    </Shell>
  );
}
