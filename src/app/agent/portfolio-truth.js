import { portfolioTruth } from "../../lib/research/portfolio-truth.mjs";

const dollars = new Intl.NumberFormat("en-US", { style:"currency",currency:"USD" });
const amount = value => value == null ? "Unavailable" : dollars.format(value);

export function PortfolioTruth({state,now}) {
  const p = portfolioTruth(state,now);
  if (!state.at) return <p>Portfolio snapshot unavailable</p>;
  return <section className="marked-portfolio" aria-label="Paper portfolio marks">
    <div>
      <span>Primary · Total Marked P&amp;L</span>
      <strong className={p.marked < 0 ? "down" : p.marked > 0 ? "up" : ""}>{amount(p.marked)}</strong>
      <small>Realized {amount(p.realized)} · Unrealized {amount(p.unrealized)}</small>
    </div>
    <div>
      <span>Primary · Capital Committed</span>
      <strong>{amount(p.committed)}</strong>
      <small>{p.open} open · {p.following} tracked after 2×</small>
    </div>
    <small>{p.missing ? p.missing+" stale or missing marks · Total withheld. " : ""}
      Paper marks only · Sell routes and maximum adverse excursion unverified.</small>
  </section>;
}
