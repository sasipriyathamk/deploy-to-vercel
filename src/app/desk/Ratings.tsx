import { clock, fmt, score, type Token } from "@/lib/desk/model";
import type { Detail } from "@/lib/desk/detail";
import { warnings } from "@/lib/desk/ratings";
import s from "./desk.module.css";
export default function Ratings({
  t,
  mc,
  data,
}: {
  t: Token;
  mc?: number;
  data?: Detail;
}) {
  const { delta } = score(t);
  const history = data?.changes.at(-1);
  return (
    <div className={s.rating}>
      <div className={s.metrics}>
        <span>
          Lock conf.<b>{t.lockScore ?? "Unknown"}</b>
        </span>
        <span>
          Conf. now
          <b>
            {t.auto ?? "Unknown"}{" "}
            {delta != null && delta !== 0 && (
              <small className={delta > 0 ? s.up : s.down}>
                {delta > 0 ? "+" : ""}
                {delta}
              </small>
            )}
          </b>
        </span>
        <span>
          Token score<b>{t.tokenScore ?? "Unscored"}</b>
        </span>
      </div>
      {warnings(t, mc).map((x) => (
        <small key={x} className={s.warn}>
          {x}
        </small>
      ))}
      {data && (
        <details>
          <summary>Why the readings differ</summary>
          <p>
            Confidence tracks trading conditions and performance since first
            alert. Token score includes market-cap tier, buy pressure and
            drawdown. Both use a 0–100 scale. Neither is a win probability.
          </p>
          <p>
            Last token check ·{" "}
            {t.checkedAt ? clock(t.checkedAt) + " IST" : "Unknown"}. Live ticks
            update price only.
          </p>
          {history && history.value !== t.auto && (
            <p className={s.warn}>
              Last logged confidence {history.value} · {clock(history.at)} IST.
              History differs from the stored reading.
            </p>
          )}
          <b>Confidence inputs</b>
          <p>
            {data.ratings.reasons.join(" · ") ||
              "No matching reasons recorded."}
          </p>
          <b>Token score contributions</b>
          {data.ratings.factors.length ? (
            <div className={s.metrics}>
              {data.ratings.factors.map((f) => (
                <span key={f.label}>
                  {f.label}
                  <b>
                    {f.value > 0 ? "+" : ""}
                    {fmt(f.value, 2)}
                  </b>
                </span>
              ))}
            </div>
          ) : (
            <p>No matching breakdown recorded.</p>
          )}
          <small>Deepnets and manual reviews stay independent.</small>
        </details>
      )}
    </div>
  );
}
