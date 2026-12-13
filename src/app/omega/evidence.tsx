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
        {t.earned} points earned · {t.realCoverage}% from real data
        {t.fallbackPoints > 0 ? " · " + t.fallbackPoints + " points from labelled fallbacks" : ""} ·{" "}
        {t.score == null ? "Not enough inputs yet." : t.score < t.earned ? "Risk cap applied." : "All inputs filled."}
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
