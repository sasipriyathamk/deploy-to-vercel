import { knownPoolAccounts, PROTOCOL_VAULT_OWNERS } from "./protocol-accounts.ts";
export const policy = {
  version: 1,
  min: 11000,
  max: 600000,
  depth: 8500,
  capacity: 3,
  size: 25,
  fee: 0.01,
  stop: 0.8,
  trail: 0.75,
  arm: 1.4,
  target: 2,
  ttl: 6 * 3600000,
};
// Keep the Phase 6 cohorts on their original entry floor.
export const researchDepth = 12000;
export const researchGate = (q, r) => gate(q, r, researchDepth);

export function marketChecks(q = {}, depth = policy.depth) {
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
      `≥ $${depth / 1000}K`,
      q.liq >= depth,
      "Thin liquidity",
    ),
    row(
      "Pool age",
      fmt(q.age) + " min",
      "≥ 10 min",
      q.age >= 10,
      "Pool under 10m",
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
// Only addresses explicitly tied to pools/vaults in the matching report.
// Do not drop holders by rank, percentage, or a free-form account label.
export function poolAddressSet(r) {
  const addresses = new Set([...PROTOCOL_VAULT_OWNERS, ...knownPoolAccounts(r?.knownAccounts)]);
  for (const m of [r?.markets, r?.marketsData].filter(Array.isArray).flat()) {
    for (const a of [m?.liquidityAAccount, m?.liquidityBAccount]) {
      if (typeof a?.owner === "string" && a.owner) addresses.add(a.owner);
    }
    for (const obj of [m, m?.market, m?.lp]) {
      for (const key of ["pubkey","address","liquidityA","liquidityB","tokenAccount","lpVault","baseVault","quoteVault","token0Vault","token1Vault",
        "vaultA","vaultB","tokenVaultA","tokenVaultB","baseVaultAddress","quoteVaultAddress",
        "coinVault","pcVault","tokenAccountA","tokenAccountB","reserveX","reserveY"]) {
        if (typeof obj?.[key] === "string" && obj[key]) addresses.add(obj[key]);
      }
    }
  }
  return addresses;
}

export function ownershipTop10(r) {
  const pools = poolAddressSet(r);
  const owners = new Map();
  for (const h of Array.isArray(r?.topHolders) ? r.topHolders : []) {
    if (pools.has(h?.address) || pools.has(h?.tokenAccount) || pools.has(h?.owner)) continue;
    if (!Number.isFinite(h?.pct) || h.pct < 0 || h.pct > 100)
      return { pct: null, source: "unknown" };
    const id = h.owner || h.address || h.tokenAccount || Symbol();
    owners.set(id, (owners.get(id) ?? 0) + h.pct);
  }
  const gmgn = r?.gmgnTop10Rate;
  if (owners.size >= 10) {
    const pct = [...owners.values()].sort((a,b)=>b-a).slice(0,10).reduce((a,b)=>a+b,0);
    return { pct, source: "rugcheck_ex_pool" };
  }
  if (Number.isFinite(gmgn) && gmgn > 0 && gmgn <= 1 &&
      [...owners.values()].reduce((a,b)=>a+b,0) <= gmgn * 100)
    return { pct: gmgn * 100, source: "gmgn" };
  return { pct: null, source: "unknown" };
}


export function gate(q, r, depth = policy.depth) {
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
  const failed = marketChecks(q, depth).find((x) => !x.pass);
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
  const { pct } = ownershipTop10(r);
  if (!r.creator || pct == null || pct > 45) return "Ownership risk or unknown";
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
// Counterfactual paper P&L for a price ratio, using Primary's $25 size and 1% fee each way.
// Same formula as mark(): size * (ratio * (1 - fee) / (1 + fee) - 1).
// Observe-first Primary exits (testing phase): no -20% stop, no 6h time limit and no
// 25% trailing stop. A Primary position closes only at the +100% (2x) target or on a
// liquidity break below $8K. Research books keep using mark() with the original exits.
export const primaryObserve = {
  capacity: null, // uncapped open positions
  postTrackMs: 7 * 86400000, // keep following a booked 2x winner for 7 days
  postTrackMax: 24, // bounded list, same size as state.closed
};
export function primaryMark(a, q, now) {
  const m = mark(a, q, now);
  if (m.stale) return m;
  const ratio = q.price / a.price;
  // Same priority as mark(): liquidity break is checked before the target.
  const exit = q.liq < 8000 ? "Liquidity break" : ratio >= policy.target ? "Target" : null;
  return { ...m, exit };
}
// Post-2x observation for a closed Target position. Never changes the booked exit,
// pnl, checked time or the pre-exit peak used by the counterfactual scenarios.
export function trackPostTarget(x, q, now) {
  if (!q || !(q.price > 0) || !(x.price > 0)) return x;
  const ratio = q.price / x.price;
  const prevPeak = Number.isFinite(x.postPeak) ? x.postPeak : Math.max(x.peak || 0, ratio);
  const higher = ratio > prevPeak;
  return {
    ...x,
    postPeak: higher ? ratio : prevPeak,
    postPeakAt: higher || !x.postPeakAt ? now : x.postPeakAt,
    postLast: q.price,
    postLastRatio: ratio,
    postChecked: now,
  };
}
export function scenarioPnl(ratio) {
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  return policy.size * ((ratio * (1 - policy.fee)) / (1 + policy.fee) - 1);
}
// 2x target, observed peak and stop-out scenarios beside the actual outcome.
// Peak is the stored peak multiple; missing or invalid peak yields null (shown as —).
export function counterfactuals(x = {}) {
  const peak = Number(x?.peak);
  return {
    target: scenarioPnl(policy.target),
    peak: Number.isFinite(peak) && peak > 0 ? scenarioPnl(peak) : null,
    stop: scenarioPnl(policy.stop),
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
