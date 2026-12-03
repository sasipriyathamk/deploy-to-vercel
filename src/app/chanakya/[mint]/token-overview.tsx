"use client";

import type { ChanakyaToken } from "@/lib/db/chanakya";
import { Avatar, TokenExternalLinks, money, multiple, pct, price, timestamp, tokenLabel } from "../token-view";

export function TokenOverview({ token }: { token: ChanakyaToken }) {
  const metrics = [
    ["Entry confidence", token.confidence],
    ["Entry market cap", money(token.entry_mcap)],
    ["Entry price", money(token.entry_price, price)],
    ["Latest market cap", money(token.last_mcap)],
    ["Latest price", money(token.last_price, price)],
    ["Current gain", pct(token.gain == null ? null : token.gain - 1)],
    ["Peak gain", multiple(token.peak)],
    ["Max drawdown", pct(token.drawdown)],
  ];

  return <section className="ck-token-overview">
    <div className="ck-detail-title"><Avatar token={token} /><h1>{token.name || tokenLabel(token)}</h1><TokenExternalLinks token={token} withLabel /></div>
    <p className="ck-mono">{token.mint}</p>
    <dl className="ck-detail-grid">{metrics.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>,
    )}</dl>
    <p className="ck-foot">Qualified {timestamp(token.qualified_at)} · Latest observation {timestamp(token.observed_at)} · IST</p>
  </section>;
}
