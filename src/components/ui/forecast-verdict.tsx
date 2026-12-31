import { Suspense } from "react";
import type { TokenForecastV3 } from "@/lib/forecast/compute-v3";
import { loadCommentary } from "@/lib/forecast/commentary";
import { computeVerdict, templateCommentary, VERDICT_LABEL, type Verdict } from "@/lib/forecast/verdict";

function Pill({ verdict }: { verdict: Verdict }) {
  return (
    <span className="keel-fc-verdict-pill" data-verdict={verdict.level} title={verdict.reason}>
      <span className="keel-fc-verdict-dot" aria-hidden="true" />
      {VERDICT_LABEL[verdict.level]}
    </span>
  );
}

async function CommentaryText({ forecast, verdict }: { forecast: TokenForecastV3; verdict: Verdict }) {
  const res = await loadCommentary(forecast).catch(() => null);
  const c = res?.commentary;
  if (!c || c.source === "template") {
    return (
      <>
        <p className="keel-fc-verdict-text">{c?.text ?? templateCommentary(forecast, verdict)}</p>
        <span className="keel-fc-verdict-tag">Rule summary · no provider request</span>
      </>
    );
  }
  return (
    <>
      <p className="keel-fc-verdict-text">{c.text}</p>
      <span className="keel-fc-verdict-tag">AI commentary · {c.modelLabel}</span>
    </>
  );
}

/** Verdict banner at the top of the forecast card. The pill is deterministic and renders immediately;
 *  the AI commentary streams in via Suspense, with the rule-based sentence as placeholder/fallback. */
export function ForecastVerdictBanner({ forecast }: { forecast: TokenForecastV3 }) {
  const at=forecast.forecastAt?Date.parse(forecast.forecastAt):NaN;
  if(forecast.status!=="ok"||!Number.isFinite(at)||at>Date.now()||Date.now()-at>15*60_000||forecast.risk6h===null||forecast.obsCount<=0)return <p className="keel-fc-verdict-text">Historical or insufficient forecast data · current assessment unknown.</p>;
  const verdict = computeVerdict(forecast);
  if (!verdict) return null;
  return (
    <div className="keel-fc-verdict" data-verdict={verdict.level} role="status" aria-label={`Forecast verdict: ${verdict.label}`}>
      <div className="keel-fc-verdict-row">
        <Pill verdict={verdict} />
        <div className="keel-fc-verdict-body">
          <Suspense
            fallback={
              <>
                <p className="keel-fc-verdict-text keel-fc-verdict-pending">{templateCommentary(forecast, verdict)}</p>
                <span className="keel-fc-verdict-tag">Rule summary</span>
              </>
            }
          >
            <CommentaryText forecast={forecast} verdict={verdict} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
