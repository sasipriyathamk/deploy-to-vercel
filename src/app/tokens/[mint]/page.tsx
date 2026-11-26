import { notFound } from "next/navigation";
import { AppNav } from "@/components/app-nav";
import { LifePills, LifeThesis } from "@/components/lifecycle-pills";
import { getDb } from "@/lib/db/index";
import { compactUsd, fmtAge, fmtTime, shortAddress, signedPct } from "@/lib/format";
import { loadLifecycle, syncTokenLifecycle } from "@/lib/lifecycle/sync";
import { sortMilestones } from "@/lib/logic/lifecycle";
import { tokenFromDb } from "@/lib/tokens/table";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { mint: string };

export async function generateMetadata({ params }: { params: Promise<Params> | Params }) {
  const { mint } = await Promise.resolve(params);
  return { title: `Keel · ${shortAddress(mint)}` };
}

function x(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n >= 10 ? `${n.toFixed(1)}x` : `${n.toFixed(digits)}x`;
}

function minutes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 60) return `${Math.round(n)}m`;
  if (n < 1440) return `${(n / 60).toFixed(n >= 600 ? 0 : 1)}h`;
  return `${(n / 1440).toFixed(1)}d`;
}

export default async function TokenDetail({ params }: { params: Promise<Params> | Params }) {
  const { mint } = await Promise.resolve(params);
  if (!mint || mint.length < 32) notFound();
  const db = await getDb();
  const found = await tokenFromDb(db, mint);
  if (!found) notFound();
  let life = found.row.lifecycle ?? await loadLifecycle(db, mint);
  if (!life) {
    try { life = await syncTokenLifecycle(db, mint); } catch { life = null; }
  }
  const r = found.row;
  const lockMc = r.lock?.entryMcapUsd ?? null;
  const peak = life?.peakMc ?? null;
  const peakX = lockMc && peak && lockMc > 0 ? peak / lockMc : null;
  const kind = (k: string) => k === "first_seen" ? "First seen" : k === "conf80_lock" ? "Conf80 lock" : k === "new_peak" ? "New peak" : k === "dip" ? "Dip" : k === "recovery" ? "Recovery" : k === "dead" ? "Ended / dead" : k;

  return (
    <div className="k-page">
      <header className="k-head">
        <div>
          <div className="k-brand"><a href="/">Keel</a></div>
          <h1>{r.symbol ?? shortAddress(r.mint)}</h1>
          <p className="k-sub">{r.name ?? shortAddress(r.mint)} · {r.createdAt ? fmtAge(r.createdAt) : "age unknown"} · conf {r.confidence ?? "—"}</p>
        </div>
        <AppNav current="tokens">
          <a className="k-btn" href={`https://gmgn.ai/sol/token/${r.mint}`} target="_blank" rel="noreferrer">GMGN</a>
        </AppNav>
      </header>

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
          <div><dt>Peak MC</dt><dd>{compactUsd(peak)}{peakX ? ` · ${x(peakX)}` : ""}</dd></div>
          <div><dt>Time to peak</dt><dd>{minutes(life?.timeToPeakMinutes)}</dd></div>
          <div><dt>Now / drawdown</dt><dd>{compactUsd(r.mcapUsd)}{life?.drawdownFromPeakPct != null ? ` · −${life.drawdownFromPeakPct.toFixed(0)}%` : ""}</dd></div>
          <div><dt>Ended</dt><dd>{life?.endedAt ? fmtTime(life.endedAt) : "—"}</dd></div>
          <div><dt>Waves / recoveries</dt><dd>{life ? `${life.waveCount} · ${life.dipRecoveries}` : "—"}</dd></div>
          <div><dt>Worst dip survived</dt><dd>{life?.maxDrawdownSurvivedPct != null ? `−${life.maxDrawdownSurvivedPct.toFixed(0)}%` : "—"}</dd></div>
          <div><dt>Peak time</dt><dd>{life?.peakAt ? fmtTime(life.peakAt) : "—"}</dd></div>
        </dl>

        <h3>Source wallet</h3>
        <dl className="k-grid">
          <div><dt>Knee buy</dt><dd>{life?.convictionLabel && life.convictionLabel !== "Size unknown" ? life.convictionLabel : "—"}</dd></div>
          <div><dt>Hold status</dt><dd>{life?.holdLabel ?? "—"}</dd></div>
        </dl>

        <h3>Two-sided flow</h3>
        <dl className="k-grid">
          <div><dt>Tape</dt><dd>{life?.flowLabel ?? "—"}</dd></div>
          <div><dt>Vol wake-up</dt><dd>{life?.volWakeup && life.volWakeupX != null ? `${life.volWakeupX.toFixed(1)}×` : "—"}</dd></div>
        </dl>

        <h3>Milestones (IST)</h3>
        {life && (life.milestones?.length ?? 0) > 0 ? (
          <ol className="k-tl">
            {sortMilestones(life.milestones ?? []).map((m, i) => (
              <li key={`${m.kind}-${m.at}-${i}`}>
                <time>{fmtTime(m.at)}</time>
                <div>
                  <b>{kind(m.kind)}</b>
                  {m.note ? ` · ${m.note}` : ""}
                  {m.confidence != null ? ` · conf ${m.confidence}` : ""}
                  {m.mcapUsd != null ? ` · ${compactUsd(m.mcapUsd)}` : ""}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="k-dim">No lifecycle memory recorded yet.</p>
        )}
      </section>
    </div>
  );
}
