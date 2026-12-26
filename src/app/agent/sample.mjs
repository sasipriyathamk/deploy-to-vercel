import { initial } from "../../lib/rules.mjs";
export function sample() {
  const at = Date.now() - 32000;
  const open = ["TIDE", "REEF"].map((symbol, i) => ({
    symbol,
    mint: "Demo" + i,
    at: at - 1200000,
    checked: at,
    price: 0.00015,
    last: i ? 0.00014 : 0.00019,
    pnl: i ? -2.12 : 6.04,
    peak: i ? 1.09 : 1.35,
    score: 90,
    reason: "Buy volume held above the hourly baseline.",
    risk: "Liquidity falls below $8,000.",
    model: "Sample",
  }));
  return {
    ...initial(),
    open,
    at,
    discovery: at,
    scanned: 3,
    scan: ["TIDE", "PORT", "REEF"].map((symbol, i) => ({
      symbol,
      mint: "Demo" + i,
      kind: i === 1 ? "Wait" : "Open",
      reason: i === 1 ? "Thin liquidity" : "Healthy buy flow",
      retry: i === 1,
      nextCheck: at + 600000,
      facts: {
        origin: "Keel lock",
        previousReason: i === 1 ? "Thin liquidity" : null,
        previousLiquidity: i === 1 ? 7200 : null,
        firstSeen: at,
        wallets: i === 1 ? 0 : 1,
        attempt: i === 1 ? 2 : 1,
        mc: 45000,
        volume: 18000,
        age: 35,
        liq: i === 1 ? 8400 : 21000,
        change: 7,
        hour: 31,
        buys: 15,
        sells: 12,
        safety: i === 1 ? null : "Passed",
      },
    })),
    used: 4,
    issues: [],
    count: 6,
    net: 13.45,
    events: [
      { kind: "Wait", symbol: "PORT", reason: "Thin liquidity", at },
      { kind: "Veto", symbol: "BUOY", reason: "Volume fading", at },
      ...open.map((x) => ({ ...x, kind: "Open" })),
    ],
  };
}
