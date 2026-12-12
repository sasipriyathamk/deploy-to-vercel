import type { Item } from "@/lib/omega/read";
import { ago, usd, xs, istDateTime, short } from "@/lib/ui/format";
import Link from "next/link";
import css from "./omega.module.css";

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
    <div className={css.panel}>
      <div className={css.heading}>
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
        {t.earned} points earned · {t.coverage}% evidence coverage ·{" "}
        {t.score == null
          ? "Needs a fresh market cap, a first observation and 50% coverage."
          : t.score < t.earned
            ? "Risk cap applied."
            : "Missing inputs earn no points."}
      </p>
      {t.catalysts.length > 0 && (
        <p className={css.catalysts}>
          <strong>Catalysts</strong> · {t.catalysts.join(" · ")}
        </p>
      )}
      {t.risks.length > 0 && <p className={css.warn}>{t.risks.join(" · ")}</p>}
      <div className={css.grid}>
        {t.factors.map((f) => (
          <div key={f.name}>
            <div className={css.heading}>
              <strong>{f.name}</strong>
              <b>
                {f.points ?? "—"} / {f.max}
              </b>
            </div>
            <div className={css.track}>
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
        <div className={css.path}>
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
