import { gainPct, istDateTime, tone, usd, xs } from "@/lib/ui/format";
import { PRO_METRICS, type ProAlert } from "@/lib/pro-alerts/store";
import "./pro-alert-card.css";

function metricValue(key: typeof PRO_METRICS[number][0], value: number | null) {
  if (value == null) return "—";
  if (key === "liq") return usd(value);
  if (key === "volMc") return value.toFixed(2);
  if (key === "chgH1") return `${value > 0 ? "+" : ""}${value.toFixed(0)}%`;
  if (key === "bundler" || key === "top10" || key === "insiders" || key === "dev") return `${value.toFixed(1)}%`;
  return value.toLocaleString("en-US");
}

export function ProAlertCard({ alert }: { alert: ProAlert }) {
  const direction = tone(alert.latestMultiple);
  const hasPeak = alert.peakAt != null && alert.peakAt > alert.entryAt;
  return (
    <section className="keel-pro-alert" data-tone={direction} aria-labelledby="keel-pro-alert-title">
      <header className="keel-pro-alert-header">
        <div>
          <h2 id="keel-pro-alert-title">PRO Suggested Alert</h2>
          <p>{alert.label} · {istDateTime(alert.entryAt)} IST</p>
        </div>
        <span className="keel-pro-alert-confidence"><strong>{alert.confidence}</strong> confidence</span>
      </header>
      <dl className="keel-pro-alert-results">
        <div><dt>Market cap at alert</dt><dd>{usd(alert.entryMcap)}</dd></div>
        <div><dt>Observed peak gain</dt><dd>{xs(alert.peakMultiple)} {alert.peakMultiple != null ? <small>{gainPct(alert.peakMultiple)}</small> : null}</dd>
          <span>{hasPeak ? `${usd(alert.peakMcap)} · ${istDateTime(alert.peakAt)} IST` : alert.entryMcap ? "No higher market cap recorded yet" : "Market cap at alert unavailable"}</span></div>
        <div><dt>Latest since alert</dt><dd>{alert.latestMultiple == null ? usd(alert.latestMcap) : gainPct(alert.latestMultiple)}</dd>
          <span>{alert.latestAt != null ? `${usd(alert.latestMcap)} · ${istDateTime(alert.latestAt)} IST` : "Awaiting a later quote"}</span></div>
      </dl>
      <dl className="keel-pro-alert-snapshot" aria-label="Metrics at alert">
        {PRO_METRICS.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{metricValue(key, alert.metrics[key])}</dd></div>)}
      </dl>
    </section>
  );
}
