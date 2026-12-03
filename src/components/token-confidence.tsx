import { compactUsd, fmtTime } from "@/lib/format";
import type { TokenRow } from "@/lib/tokens/view";

const sources = {
  published: "Published confidence",
  lock: "Conf80 lock",
  intel: "Intel alert",
  history: "Score history",
};

export function ConfidenceBadge({ value }: { value: number | null | undefined }) {
  const band = value == null ? "missing" : value > 85 ? "high" : value >= 80 ? "strong" : value >= 70 ? "watch" : "low";
  const labels = { missing: "Unavailable", high: "Above 85", strong: "Strong", watch: "Watch", low: "Low" };
  return <span className={`k-confidence-badge k-confidence-${band}`} aria-label={`Confidence: ${value ?? "unavailable"}, ${labels[band]}`}>
    <b>{value ?? "—"}</b> {labels[band]}
  </span>;
}

export function TokenConfidence({ row }: { row: TokenRow }) {
  const entry = row.confidenceEntry;
  return (
    <div className="k-token-comparison">
      {entry && <div>
        <strong>Logged above 85</strong>
        <ConfidenceBadge value={entry.confidence} />
        <span>MC {compactUsd(entry.mcapUsd)}</span>
        {entry.priceUsd != null && <small>Price {compactUsd(entry.priceUsd)}</small>}
        <small>{entry.symbol ? `${entry.symbol} · ` : ""}{fmtTime(entry.at)} · {sources[entry.source]}</small>
      </div>}
      <div>
        <strong>Latest</strong>
        <ConfidenceBadge value={row.confidence} />
        <span>MC {compactUsd(row.mcapUsd)}</span>
        {row.priceAt != null && <small>Price at {fmtTime(new Date(row.priceAt).toISOString())}</small>}
      </div>
    </div>
  );
}
