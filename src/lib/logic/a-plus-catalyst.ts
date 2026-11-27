/**
 * A+ Catalyst: a strict AND-gate on top of Conf80.
 * Pure evaluator only — no wallet size, hold status, or MC cap.
 */

export const A_PLUS_PATH_A = "path_a_1_72h" as const;
export const A_PLUS_PATH_B = "path_b_wakeup_72h_plus" as const;
export type APlusPath = typeof A_PLUS_PATH_A | typeof A_PLUS_PATH_B;

export const A_PLUS_PATH_LABEL: Record<APlusPath, string> = {
  path_a_1_72h: "1–72h Breakout",
  path_b_wakeup_72h_plus: "72h+ Volume Wakeup",
};

export const A_PLUS_REASON_LABEL: Record<string, string> = {
  liq_mc_lt_20_or_missing: "Liq/MC below 20% or missing",
  safety_lt_70_or_missing: "Safety below 70 or missing",
  top10_gt_40_or_invalid: "Top-10 above 40% or invalid",
  pair_age_unknown: "Pair age unknown",
  pair_age_lt_1h: "Pair age under 1 hour",
  path_a_no_vol_or_buy_pressure: "Need 1h Vol/MC ≥ 0.10 or buy pressure ≥ 60%",
  blowoff_1h_gt_100: "1h change above +100%",
  stale_low_vol_mc: "No volume wakeup (1h Vol/MC < 0.15)",
};

export type APlusInput = {
  liqUsd?: number | null;
  mcapUsd?: number | null;
  safety?: number | null;
  /** RugCheck / Keel canonical top-10 holder % (0–100) or a 0–1 fraction. */
  top10Pct?: number | null;
  /** GMGN top_10_holder_rate fallback when canonical top-10 is missing. */
  gmgnTop10Rate?: number | null;
  pairAgeHours?: number | null;
  pairCreatedAt?: Date | string | number | null;
  now?: Date;
  dexVolH1?: number | null;
  gmgnVolMcap?: number | null;
  buyPressure?: number | null;
  buysH1?: number | null;
  sellsH1?: number | null;
  priceChange1hPct?: number | null;
};

export type APlusMetrics = {
  liqMcPct: number | null;
  volMc: number | null;
  buyPressurePct: number | null;
  safety: number | null;
  top10Pct: number | null;
  pairAgeHours: number | null;
  priceChange1hPct: number | null;
};

export type APlusEvaluation = {
  qualified: boolean;
  path: APlusPath | null;
  failReasons: string[];
  metrics: APlusMetrics;
};

export function finiteNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function maxFinite(...values: Array<number | null | undefined>): number | null {
  const xs = values.filter((v): v is number => v != null && Number.isFinite(v));
  return xs.length ? Math.max(...xs) : null;
}

/** Holder concentration as 0–100. Values in (0, 1] are treated as fractions. >100 or <0 is invalid. */
export function normalizeTop10Pct(raw: number | null | undefined): { value: number | null; invalid: boolean } {
  const n = finiteNum(raw);
  if (n == null) return { value: null, invalid: false };
  if (n < 0) return { value: n, invalid: true };
  const pct = n <= 1 ? n * 100 : n;
  if (pct > 100) return { value: pct, invalid: true };
  return { value: pct, invalid: false };
}

export function canonicalTop10(
  rugPct: number | null | undefined,
  gmgnRate: number | null | undefined,
): { value: number | null; invalid: boolean } {
  if (finiteNum(rugPct) != null) return normalizeTop10Pct(rugPct);
  return normalizeTop10Pct(gmgnRate);
}

/** Accept 0–1 fractions or 0–100 percents; else derive from 1h buys/sells. */
export function normalizeBuyPressurePct(
  pressure: number | null | undefined,
  buys: number | null | undefined,
  sells: number | null | undefined,
): number | null {
  const p = finiteNum(pressure);
  if (p != null && p >= 0) return p <= 1 ? p * 100 : p;
  const b = finiteNum(buys);
  const s = finiteNum(sells);
  if (b == null || s == null || b + s <= 0) return null;
  return (b / (b + s)) * 100;
}

/** max(DexScreener volH1 / MC, GMGN vol_mcap), ignoring null/NaN. */
export function volMcOf(
  dexVolH1: number | null | undefined,
  mcap: number | null | undefined,
  gmgnVolMcap: number | null | undefined,
): number | null {
  const vol = finiteNum(dexVolH1);
  const mc = finiteNum(mcap);
  const fromDex = vol != null && mc != null && mc > 0 ? vol / mc : null;
  return maxFinite(fromDex, finiteNum(gmgnVolMcap));
}

export function pairAgeHoursOf(
  pairCreatedAt: Date | string | number | null | undefined,
  now = new Date(),
  alreadyHours?: number | null,
): number | null {
  const given = finiteNum(alreadyHours);
  if (given != null && given >= 0) return given;
  if (pairCreatedAt == null || pairCreatedAt === "") return null;
  let ms: number;
  if (pairCreatedAt instanceof Date) ms = pairCreatedAt.getTime();
  else if (typeof pairCreatedAt === "number") {
    ms = pairCreatedAt < 1e12 ? pairCreatedAt * 1000 : pairCreatedAt;
  } else {
    const parsed = Date.parse(pairCreatedAt);
    ms = Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  if (!Number.isFinite(ms)) return null;
  const hours = (now.getTime() - ms) / 3_600_000;
  return Number.isFinite(hours) ? hours : null;
}

export function evaluateAPlusCatalyst(input: APlusInput): APlusEvaluation {
  const mcap = finiteNum(input.mcapUsd);
  const liq = finiteNum(input.liqUsd);
  const liqMcPct = liq != null && liq > 0 && mcap != null && mcap > 0 ? (liq / mcap) * 100 : null;
  const safety = finiteNum(input.safety);
  const top10 = canonicalTop10(input.top10Pct, input.gmgnTop10Rate);
  const pairAgeHours = pairAgeHoursOf(input.pairCreatedAt, input.now ?? new Date(), input.pairAgeHours);
  const volMc = volMcOf(input.dexVolH1, mcap, input.gmgnVolMcap);
  const buyPressurePct = normalizeBuyPressurePct(input.buyPressure, input.buysH1, input.sellsH1);
  const priceChange1hPct = finiteNum(input.priceChange1hPct);

  const failReasons: string[] = [];
  if (liqMcPct == null || liqMcPct < 20) failReasons.push("liq_mc_lt_20_or_missing");
  if (safety == null || safety < 70) failReasons.push("safety_lt_70_or_missing");
  if (top10.invalid || top10.value == null || top10.value > 40) failReasons.push("top10_gt_40_or_invalid");
  if (pairAgeHours == null) failReasons.push("pair_age_unknown");
  else if (pairAgeHours < 1) failReasons.push("pair_age_lt_1h");

  let path: APlusPath | null = null;
  if (pairAgeHours != null && pairAgeHours >= 1 && pairAgeHours <= 72) {
    const volOk = volMc != null && volMc >= 0.1;
    const buyOk = buyPressurePct != null && buyPressurePct >= 60;
    if (!volOk && !buyOk) failReasons.push("path_a_no_vol_or_buy_pressure");
    if (priceChange1hPct != null && priceChange1hPct > 100) failReasons.push("blowoff_1h_gt_100");
    if (volOk || buyOk) {
      if (priceChange1hPct == null || priceChange1hPct <= 100) path = A_PLUS_PATH_A;
    }
  } else if (pairAgeHours != null && pairAgeHours > 72) {
    if (volMc == null || volMc < 0.15) failReasons.push("stale_low_vol_mc");
    if (volMc != null && volMc >= 0.15) path = A_PLUS_PATH_B;
  }

  const metrics: APlusMetrics = {
    liqMcPct,
    volMc,
    buyPressurePct,
    safety,
    top10Pct: top10.value,
    pairAgeHours,
    priceChange1hPct,
  };
  const qualified = failReasons.length === 0 && path != null;
  return { qualified, path, failReasons, metrics };
}
