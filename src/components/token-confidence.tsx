import { compactUsd, fmtTime } from "@/lib/format";
import type { TokenRow } from "@/lib/tokens/view";

const sources = {
  published: "Published confidence",
  lock: "Conf80 lock",
  intel: "Intel alert",
  history: "Score history",
};

export function TokenConfidence({ row }: { row: TokenRow }) {
  const entry = row.confidenceEntry;
  return (
    <div className="k-token-comparison">
      {entry && <div>
        <strong>Logged above 85</strong>
        <span>Confidence {entry.confidence} · MC {compactUsd(entry.mcapUsd)}</span>
        {entry.priceUsd != null && <small>Price {compactUsd(entry.priceUsd)}</small>}
        <small>{entry.symbol ? `${entry.symbol} · ` : ""}{fmtTime(entry.at)} · {sources[entry.source]}</small>
      </div>}
      <div>
        <strong>Latest</strong>
        <span>Confidence {row.confidence ?? "—"} · MC {compactUsd(row.mcapUsd)}</span>
        {row.priceAt != null && <small>Price at {fmtTime(new Date(row.priceAt).toISOString())}</small>}
      </div>
    </div>
  );
}
