import { initial } from "../lib/rules.mjs";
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
    scanned: 18,
    used: 4,
    issues: [],
    count: 6,
    net: 13.45,
    events: [
      { kind: "Skip", symbol: "PORT", reason: "Thin liquidity", at },
      { kind: "Veto", symbol: "BUOY", reason: "Volume fading", at },
      ...open.map((x) => ({ ...x, kind: "Open" })),
    ],
  };
}
