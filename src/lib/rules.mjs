export const policy = {
  version: 1,
  min: 11000,
  max: 600000,
  depth: 12000,
  capacity: 3,
  size: 25,
  fee: 0.01,
  stop: 0.8,
  trail: 0.75,
  arm: 1.4,
  target: 2,
  ttl: 6 * 3600000,
};
export function gate(q, r) {
  const p = policy;
  if (
    !q ||
    ![
      q.price,
      q.mc,
      q.liq,
      q.age,
      q.buys,
      q.sells,
      q.volume,
      q.change,
      q.hour,
    ].every(Number.isFinite) ||
    !(q.price > 0 && q.mc > 0 && q.liq >= 0 && q.age >= 0)
  )
    return "Incomplete quote";
  if (q.mc > p.max) return "Above cap · log only";
  if (q.mc < p.min) return "Below entry band";
  if (q.liq < p.depth) return "Thin liquidity";
  if (q.age < 10 || q.age > 1440) return "Outside 10m–24h window";
  if (!(q.change >= -10 && q.change <= 60 && q.hour > -30 && q.hour < 500))
    return "Unstable momentum";
  if (!(q.volume >= 5000 && q.buys >= 12 && q.buys > q.sells))
    return "Weak buy flow";
  if (!r) return "Safety pending";
  if (
    r.rugged !== false ||
    r.token?.mintAuthority !== null ||
    r.token?.freezeAuthority !== null ||
    !Number.isFinite(r.score_normalised) ||
    r.score_normalised < 0 ||
    r.score_normalised >= 70
  )
    return "Contract risk or unknown";
  const groups = r.insiderNetworks;
  if (
    r.graphInsidersDetected >= 80 &&
    (!groups?.length || !(r.token.supply > 0))
  )
    return "Insider supply unknown";
  if (
    groups?.length &&
    !(
      groups.reduce((n, g) => n + Number(g.currentHolding), 0) /
        r.token.supply <
      0.3
    )
  )
    return "Insider concentration";
  const top = r.topHolders?.slice(0, 10);
  if (
    !r.creator ||
    !top ||
    top.length < 10 ||
    top.some((h) => !Number.isFinite(h.pct) || h.pct < 0) ||
    top.reduce((n, h) => n + h.pct, 0) > 45
  )
    return "Ownership risk or unknown";
  const score =
    70 +
    (q.liq >= 20000 ? 10 : 0) +
    (q.buys >= 1.5 * q.sells ? 10 : 0) +
    (q.volume >= 15000 ? 10 : 0);
  if (score < (q.wallets >= 2 ? 80 : 85))
    return "Score " + score + " below entry";
  return score;
}
export function mark(a, q, now) {
  if (!q || !(q.price > 0 && q.mc > 0 && q.liq >= 0))
    return { ...a, stale: true };
  const p = policy,
    ratio = q.price / a.price,
    peak = Math.max(a.peak, ratio);
  const exit =
    q.liq < 8000
      ? "Liquidity break"
      : ratio <= p.stop
        ? "Stop loss"
        : ratio >= p.target
          ? "Target"
          : peak >= p.arm && ratio <= peak * p.trail
            ? "Trailing stop"
            : now - a.at >= p.ttl
              ? "Time limit"
              : null;
  return {
    ...a,
    stale: false,
    peak,
    last: q.price,
    checked: now,
    exit,
    hit2x: a.hit2x || (q.mc >= 2 * a.mc ? now : null),
    pnl: p.size * ((ratio * (1 - p.fee)) / (1 + p.fee) - 1),
  };
}
export function initial() {
  return {
    open: [],
    closed: [],
    events: [],
    net: 0,
    count: 0,
    scanned: 0,
    used: 0,
  };
}
