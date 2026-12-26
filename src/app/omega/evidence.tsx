import type { Item } from "@/lib/omega/read";
import { ago, usd, xs, istDateTime, short } from "@/lib/ui/format";
import Link from "next/link";

export function Evidence({
  item: t,
  now,
  detail = false,
}: {
  item: Item;
  now: number;
  detail?: boolean;
}) {
  return (
    <div className="om-panel">
      <div className="om-heading">
        <h2>
          Omega Score · {t.score ?? "—"} <small>/ 100</small>
        </h2>
        <span data-state={t.state}>{t.state}</span>
        {detail ? (
          <Link href="/omega">All scores ↗</Link>
        ) : (
          <Link href={"/tokens/" + t.mint}>{short(t.mint)} ↗</Link>
        )}
      </div>
      <p>
        {t.realCoverage}% direct evidence · {100 - t.coverage}% missing
        {t.curvePoints > 0 && <> · {t.curvePoints} curve points</>}
        {t.score != null && <> · {t.earned} points before caps</>}
        {t.cap < 100 && <> · Risk ceiling {t.cap}</>}
      </p>
      {!t.priceFresh && <p className="om-warn">No fresh quote. Any displayed change uses the last sample.</p>}
      {t.score == null && <p>Scoring needs a fresh quote, a discovery baseline and at least 50% direct evidence.</p>}
      <p>
        Frozen lock {usd(t.lockMc)} at {istDateTime(t.lockedAt)} IST · {xs(t.lockRatio)} since lock
      </p>
      {t.catalysts.length > 0 && (
        <p className="om-catalysts">
          <strong>Catalysts</strong> · {t.catalysts.join(" · ")}
        </p>
      )}
      {t.risks.length > 0 && <p className="om-warn">{t.risks.join(" · ")}</p>}
      <div className="om-grid">
        {t.factors.map((f) => (
          <div key={f.name}>
            <div className="om-heading">
              <strong>
                {f.name}
                {f.tag !== "real" && <em className="om-tag" data-tag={f.tag}>{f.tag}</em>}
              </strong>
              <b>
                {f.points ?? "—"} / {f.max}
              </b>
            </div>
            <div className="om-track">
              <i style={{ width: ((f.points ?? 0) * 100) / f.max + "%" }} />
            </div>
            <small>{f.detail}</small>
          </div>
        ))}
      </div>
      <p>
        First seen {usd(t.first)} → {usd(t.mc)} ({xs(t.ratio)}) · Price age{" "}
        {ago(t.priceAt, now)} · Rank {istDateTime(t.rankAt)} · Baseline{" "}
        {istDateTime(t.baseline)} · Deepnets {istDateTime(t.reviewAt)} · IST
      </p>
      {t.path.length > 0 && (
        <div className="om-path">
          {t.path.map((s, i) => (
            <div key={i}>
              <small>{s.kind}</small>
              <strong>{usd(s.mc)}</strong>
              <small>{istDateTime(s.at)}</small>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
