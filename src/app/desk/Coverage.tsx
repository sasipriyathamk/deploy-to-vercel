import { coverage, dnScore } from "@/lib/desk/quality";
import { clock, fmt, type Token } from "@/lib/desk/model";
import type { Tick } from "./useLiveDexPrices";
import s from "./desk.module.css";
export default function Coverage({
  t,
  tick,
  now,
}: {
  t: Token;
  tick?: Tick;
  now: number;
}) {
  const q = coverage(t, now, tick?.pair);
  return (
    <details className={s.coverage}>
      <summary>
        <span>
          Data coverage · {q.filled}/{q.total}
        </span>
        <strong className={q.issues.length || q.gaps.length ? s.warn : s.up}>
          {q.percent}% {q.issues.length ? " · Check" : ""}
        </strong>
      </summary>
      {q.gaps.length > 0 && <p>Gaps · {q.gaps.join(" · ")}</p>}
      {q.issues.map((x) => (
        <p key={x} className={s.warn}>
          {x}
        </p>
      ))}
      <p>
        Deepnets ·{" "}
        {t.dn
          ? t.dn.status + " · " + fmt(dnScore(t.dn)) + "/100"
          : "Awaiting review"}
        {t.dn?.walletSupplyPct != null &&
          " · " + fmt(t.dn.walletSupplyPct) + "% supply"}
      </p>
      <p>
        FOMO ·{" "}
        {t.fomo?.posts != null
          ? t.fomo.posts +
            " pre-lock theses · " +
            fmt(t.fomo.authors) +
            " authors · " +
            t.fomo.source +
            " · " +
            clock(t.fomo.at)
          : "No verified window"}
      </p>
      <p>X · {t.xAt ? "Mint search " + clock(t.xAt) : "No verified search"}</p>
      <p>
        DEX payment · {t.paidAt ? clock(t.paidAt) : "Unconfirmed"} · CTO ·{" "}
        {t.ctoAt ? clock(t.ctoAt) : "Unconfirmed"}
      </p>
      <small>
        IST · Coverage measures available fields. Historical records can be
        stale. No estimate of trade success.
      </small>
    </details>
  );
}
