/** Client-safe A+ rule labels (mirror of evaluateAPlusCatalyst thresholds; display only). */
export const A_PLUS_RULES = [
  { key: "liqMcPct", label: "Liquidity / MC", rule: "≥ 20%" },
  { key: "safety", label: "GMGN safety", rule: "≥ 70" },
  { key: "top10Pct", label: "Top-10 holders", rule: "≤ 40%" },
  { key: "pairAgeHours", label: "Pair age", rule: "≥ 1h (path A 1–72h, path B > 72h)" },
  { key: "volMc", label: "Vol 1h / MC", rule: "path A ≥ 0.10 (or buy pressure); path B ≥ 0.15" },
  { key: "buyPressurePct", label: "Buy pressure", rule: "path A ≥ 60% (or vol/MC)" },
  { key: "priceChange1hPct", label: "Price change 1h", rule: "path A ≤ 100%" },
] as const;
