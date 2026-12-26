export const t = 1798266000000;
export function fixture(mint = "mint") {
  const stamp = { mint, pool: "pool", observed: t, received: t };
  const primary = {
    ...stamp,
    price: 1,
    mc: 50000,
    liq: 20000,
    age: 15,
    volume: 30000,
    buys: 25,
    sells: 12,
    change: 5,
    hour: 30,
  };
  const risk = {
    ...stamp,
    rugged: false,
    token: { mintAuthority: null, freezeAuthority: null },
    score_normalised: 1,
    creator: "dev",
    verifiedPools: ["pool"],
    topHolders: Array.from({ length: 11 }, (_, i) => ({ owner: i ? "owner" + i : "pool", pct: 2 })),
  };
  return {
    mint,
    lockId: String(t * 1000),
    protocol: "pumpswap",
    source: "tracked",
    pool: "pool",
    checks: [{ at: t, primary, risk }],
    marks: [1, 0.79, 0.5].map((price, i) => ({
      ...primary,
      price,
      observed: t + 1000 + i * 120000,
      received: t + 1000 + i * 120000,
    })),
  };
}
export function order(mint, at = t) {
  const e = fixture(mint);
  const episode = { mint, pool: e.pool, lockId: String(at * 1000), source: "tracked" };
  const evidence = (when) => ({
    at: when,
    primary: { ...e.checks[0].primary, observed: when, received: when },
    risk: { ...e.checks[0].risk, observed: when, received: when },
  });
  const intent = { kind: "INTENT", id: mint, episode, at, check: evidence(at) };
  const sell = (when, usdc) => ({
    at: when,
    mint,
    pool: e.pool,
    side: "SELL",
    tokens: "24990000",
    source: "fixture",
    usdc,
    cost: 10000,
    impactBps: 30,
  });
  const fill = {
    kind: "FILL",
    intent: mint,
    id: mint + "-fill",
    at: at + 2000,
    check: evidence(at + 2000),
    buy: { ...sell(at + 1000, 24990000), side: "BUY" },
    reverse: sell(at + 2000, 24800000),
  };
  const quote = (when, price) => ({
    at: when,
    price,
    mc: 50000 * price,
    liq: 20000,
    pool: e.pool,
    mint,
  });
  const tick = (when, price) => ({
    kind: "MARK",
    id: mint + "-" + when,
    intent: mint,
    at: when,
    quote: quote(when, price),
    sell: sell(when, Math.round(24990000 * price)),
  });
  const exit = (when, usdc) => ({
    kind: "SELL",
    id: mint + "-exit-" + when,
    intent: mint,
    at: when,
    sell: sell(when, usdc),
  });
  return { intent, fill, tick, exit };
}
