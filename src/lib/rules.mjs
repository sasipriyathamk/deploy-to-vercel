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
export function marketChecks(q = {}) {
  const fmt = (n, unit = "") =>
    Number.isFinite(n)
      ? unit + Number(n.toFixed(2)).toLocaleString("en-US")
      : "Missing";
  const row = (label, value, target, pass, reason) => ({
    label,
    value,
    target,
    pass,
    reason,
  });
  return [
    row(
      "Market cap",
      fmt(q.mc, "$"),
      "$11K–$600K",
      q.mc >= policy.min && q.mc <= policy.max,
      q.mc > policy.max ? "Above cap · log only" : "Below entry band",
    ),
    row(
      "Liquidity",
      fmt(q.liq, "$"),
      "≥ $12K",
      q.liq >= policy.depth,
      "Thin liquidity",
    ),
    row(
      "Pool age",
      fmt(q.age) + " min",
      "10–1,440 min",
      q.age >= 10 && q.age <= 1440,
      "Outside 10m–24h window",
    ),
    row(
      "Change · 5m",
      fmt(q.change) + "%",
      "−10% to +60%",
      q.change >= -10 && q.change <= 60,
      "Unstable momentum",
    ),
    row(
      "Change · 1h",
      fmt(q.hour) + "%",
      "Above −30%, below +500%",
      q.hour > -30 && q.hour < 500,
      "Unstable momentum",
    ),
    row(
      "Volume · 1h",
      fmt(q.volume, "$"),
      "≥ $5K",
      q.volume >= 5000,
      "Weak buy flow",
    ),
    row(
      "Buys / sells · 5m",
      fmt(q.buys) + " / " + fmt(q.sells),
      "≥ 12 buys, more buys than sells",
      q.buys >= 12 && q.buys > q.sells,
      "Weak buy flow",
    ),
  ];
}
export function scoreCard(q) {
  const factors = [
    ["Depth ≥ $20K", q.liq >= 20000],
    ["Buys ≥ 1.5× sells", q.buys >= 1.5 * q.sells],
    ["Hourly volume ≥ $15K", q.volume >= 15000],
  ];
  return {
    score: 70 + 10 * factors.filter((x) => x[1]).length,
    threshold: q.wallets >= 2 ? 80 : 85,
    factors,
  };
}
export function gate(q, r) {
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
  const failed = marketChecks(q).find((x) => !x.pass);
  if (failed) return failed.reason;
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
  const { score, threshold } = scoreCard(q);
  if (score < threshold) return "Score " + score + " below entry";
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
