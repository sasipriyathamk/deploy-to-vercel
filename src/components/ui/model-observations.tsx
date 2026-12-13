import { activity, support } from "@/lib/degen/activity";
import { windows } from "@/lib/degen/model";
import type { readObservation } from "@/lib/degen/read";
import { change, day, pct, type N } from "@/lib/desk/model";
import type { SocialReportView } from "@/lib/social-research/types";
import { istDateTime, istTime, usd } from "@/lib/ui/format";
import s from "./model-observations.module.css";

type Result = Awaited<ReturnType<typeof readObservation>>;
function move(v: N) {
  return (
    <strong className={v == null ? "" : v < 0 ? "down" : v > 0 ? "up" : ""}>
      {v == null ? "Unavailable" : pct(v)}
    </strong>
  );
}

export function ModelObservations({
  data,
  report,
  now,
}: {
  data: Result | null;
  report: SocialReportView | null;
  now: number;
}) {
  const r = data?.row;
  if (!r)
    return (
      <section className="card pad" id="observations">
        <h2>Keel Model Observations</h2>
        <p className="dim">
          {data?.reason ?? "Model history could not load. Reload to retry."}
        </p>
      </section>
    );
  const eligible = r.lock >= 11000 && r.lock < 80000;
  const path = r.pathSummary;
  const state = activity(r, now);
  const recent = r.seriesAt != null && now - r.seriesAt <= 15 * 60000;
  const events = r.catalysts.filter(
    (x) => x?.startsWith("CTO") || x?.startsWith("DEX paid"),
  );
  const story = report?.counts.verified ? report.story?.narratives[0] : null;
  const due = windows.filter((m) => m <= r.elapsed).length;
  const risk =
    state !== "Active"
      ? state
      : !recent
        ? "Awaiting fresh sample"
        : "Exit risk · " + r.risk;
  return (
    <section
      className={s.panel}
      id="observations"
      aria-labelledby="model-heading"
    >
      <header>
        <div>
          <small>
            First lock · {istDateTime(r.at)} IST · {usd(r.lock)}
          </small>
          <h2 id="model-heading">Keel Model Observations</h2>
        </div>
        {eligible && (
          <a href={`/degen?day=${day(r.at)}&mint=${r.mint}`}>Degen replay</a>
        )}
      </header>
      <div className={s.tags}>
        <b>
          {recent
            ? r.pattern
            : path
              ? "Historical · " + r.pattern
              : "Awaiting samples"}
        </b>
        <b
          className={
            state === "Needs price"
              ? s.caution
              : state !== "Active" || r.risk === "High"
                ? s.danger
                : recent && r.risk === "Low"
                  ? s.good
                  : s.caution
          }
        >
          {risk}
        </b>
        {r.missedDouble && <b className={s.caution}>2× before first quote</b>}
      </div>
      <div className={s.stats}>
        <div>
          <small>Confidence · lock → now</small>
          <strong>
            {r.confidence ?? "—"} → {r.current ?? "—"}
          </strong>
        </div>
        {eligible ? (
          <div>
            <small>Degen V0 · at lock</small>
            <strong>{r.score ?? "Unscored"}</strong>
          </div>
        ) : (
          <div>
            <small>Tracked buys by lock</small>
            <strong>{r.demand}</strong>
          </div>
        )}
        <div>
          <small>Confirmation</small>
          <strong>
            {r.confirmation == null
              ? recent
                ? "Incomplete"
                : "Pending"
              : r.confirmation + "/100"}
          </strong>
        </div>
        <div>
          <small>Captured / due</small>
          <strong>
            {r.returns.filter((v) => v != null).length} / {due}
          </strong>
        </div>
      </div>
      <div className={s.columns}>
        <div>
          <h3>Market path</h3>
          {path && r.seriesAt ? (
            <p>
              At {istDateTime(r.seriesAt)} IST, MC was{" "}
              <strong>{usd(path.mc)}</strong> ({move(change(path.mc, r.lock))}{" "}
              from lock).{" "}
              {r.drawdown !== null && r.drawdown < 0 ? (
                <>
                  It was {move(r.drawdown)} from the sampled high of{" "}
                  {usd(path.peak)}.{" "}
                </>
              ) : (
                <>It matched the sampled high. </>
              )}
              {r.depth != null ? (
                <>Liquidity was {move(r.depth)} versus lock.</>
              ) : (
                "Liquidity comparison unavailable."
              )}
            </p>
          ) : (
            <p>Waiting for the first stored quote after lock.</p>
          )}
          {path?.breach && (
            <p>
              Below {usd(r.lock * 0.8)} at {istTime(path.breach)} IST.{" "}
              {path.reclaim
                ? "First reclaim of lock MC at " +
                  istTime(path.reclaim) +
                  " IST."
                : "No reclaim recorded."}{" "}
              Sampled low {usd(path.low)}.
            </p>
          )}
          {r.minutes != null && (
            <p>First recorded 2× at +{r.minutes.toFixed(1)} min.</p>
          )}
          {r.reasons.length > 0 && (
            <p className={s.caution}>{r.reasons.join(" · ")}</p>
          )}
        </div>
        <div>
          <h3>Demand & catalyst evidence</h3>
          <p>
            {r.demand} tracked {r.demand === 1 ? "buy" : "buys"} by lock ·{" "}
            {support(r).join(" · ")}
          </p>
          {r.inputs.length > 0 && (
            <p>
              {r.inputs
                .filter(
                  (input) =>
                    input.startsWith("Volume pace") ||
                    input.startsWith("Buy share"),
                )
                .join(" · ")}
            </p>
          )}
          {!story && r.savedStory && (
            <p className={s.story}>
              Saved FOMO summary · {istDateTime(r.savedStory.at)} IST ·{" "}
              {r.savedStory.text}
            </p>
          )}
          {events.length > 0 && <p>{events.join(" · ")}</p>}
          {report ? (
            <p>
              <a href="#socials">Social heat {report.heat}/100</a> ·{" "}
              {report.counts.verified} verified posts ·{" "}
              {istDateTime(report.fetchedAt)} IST
              {story && (
                <span className={s.story}>Saved AI theme · {story}</span>
              )}
            </p>
          ) : (
            <p>
              <a href="#socials">No saved social research · Review</a>
            </p>
          )}
        </div>
      </div>
      {!eligible && (
        <small>
          Outside the $11K to under $80K Degen cohort. No V0 rank or paper
          comparison.
        </small>
      )}
      <details>
        <summary>
          {r.observations} samples ·{" "}
          {r.gaps.length
            ? r.gaps.length + (r.gaps.length === 1 ? " data gap" : " data gaps")
            : "Coverage & evidence"}
        </summary>
        <div className={s.checks}>
          {windows.map((m, i) => (
            <div key={m}>
              <small>+{m}m</small>
              {m > r.elapsed
                ? "Pending"
                : r.returns[i] == null
                  ? "No quote"
                  : move(r.returns[i])}
            </div>
          ))}
        </div>
        <p>
          First 8h ·{" "}
          {r.firstMinute != null
            ? "first quote at +" + r.firstMinute.toFixed(1) + "m"
            : "no quote"}{" "}
          · {r.sources.join(" / ") || "awaiting source"}
        </p>
        {r.inputs.length > 0 && <p>{r.inputs.join(" · ")}</p>}
        {eligible ? (
          <p>
            Paper replay · {r.outcome}
            {r.trade && (
              <>
                {" "}
                · fixed{" "}
                {r.baselineGain == null ? "unresolved" : move(r.baselineGain)} ·
                split{" "}
                {r.split?.gain == null ? r.split?.status : move(r.split.gain)}
              </>
            )}
          </p>
        ) : null}
        {r.gaps.length > 0 && <p className={s.caution}>{r.gaps.join(" · ")}</p>}
      </details>
    </section>
  );
}
