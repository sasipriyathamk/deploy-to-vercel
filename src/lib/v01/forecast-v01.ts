/**
 * Pipzo V0.1 Calibrated Research Signals (V0.1 UI ONLY).
 *
 * Strictly grounded in Keel Quant Reviewer 24 Dec 2026 PIT study on conf80_locks
 * (n = 1,034 locks with >= 6h follow-up, 18-24 Dec 2026).
 *
 * Hard rules enforced:
 * - Never modifies existing forecast_v3 output on legacy Keel pages.
 * - No multi-feature logistic regression (failed to beat best single feature OOS).
 * - Never uses stageLabel or dex_paid as features.
 * - Never reports a finding with n < 30; tags n < 100 as low confidence.
 * - Probabilities only; not financial advice.
 */
import type { V01ForecastSignals, V01SignalRow } from "./types";

const BASE_2X_PCT = 25.8;
const BASE_DEATH_PCT = 69.1;

export type V01ForecastInput = {
  pairCreatedAtMs: number | null;
  lockAtMs: number | null;
  nowMs: number;
  entryMomentum: number | null;
  entryMcapUsd: number | null;
  intelWalletCount: number;
  waitedLock: boolean;
  rawForecastDrop70Pct6h: number | null;
};

function fmtAge(hours: number): string {
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + "m";
  if (hours < 48) return hours.toFixed(1) + "h";
  return Math.round(hours / 24) + "d";
}

export function buildV01ForecastSignals(input: V01ForecastInput): V01ForecastSignals {
  const refTime = input.lockAtMs ?? input.nowMs;
  const pairAgeHours =
    input.pairCreatedAtMs != null && refTime > input.pairCreatedAtMs
      ? (refTime - input.pairCreatedAtMs) / 3_600_000
      : null;

  const signals: V01SignalRow[] = [];

  let calibratedDeathPct: number | null = null;
  if (input.entryMomentum != null) {
    const m = input.entryMomentum;
    if (m >= 85) {
      calibratedDeathPct = 92.2;
      signals.push({
        id: "mom-high",
        label: "Entry momentum (best death predictor, ROC 0.851)",
        featureValue: Math.round(m) + " (>= 85)",
        metric: "Death risk",
        ratePct: 92.2,
        baseRatePct: BASE_DEATH_PCT,
        lift: "1.33×",
        n: 464,
        confidence: "high",
        tone: "risk",
        note: "Hyper-active launches at lock almost always die (92.2% vs 69.1% base).",
      });
    } else if (m < 60) {
      calibratedDeathPct = 35.8;
      signals.push({
        id: "mom-calm",
        label: "Entry momentum (best death predictor, ROC 0.851)",
        featureValue: Math.round(m) + " (< 60)",
        metric: "Death risk",
        ratePct: 35.8,
        baseRatePct: BASE_DEATH_PCT,
        lift: "0.50×",
        n: 302,
        confidence: "high",
        tone: "positive",
        note: "Calmer entry momentum cuts death risk roughly in half (35.8% vs 69.1% base).",
      });
    } else {
      calibratedDeathPct = 69.1;
      signals.push({
        id: "mom-mid",
        label: "Entry momentum (best death predictor, ROC 0.851)",
        featureValue: Math.round(m) + " (60–84)",
        metric: "Death risk",
        ratePct: BASE_DEATH_PCT,
        baseRatePct: BASE_DEATH_PCT,
        lift: "1.00×",
        n: 268,
        confidence: "high",
        tone: "neutral",
        note: "Mid-range entry momentum sits near the 69.1% base death rate.",
      });
    }
  }

  let calibrated2xPct: number | null = BASE_2X_PCT;
  if (pairAgeHours != null) {
    if (pairAgeHours >= 30 * 24) {
      if (calibratedDeathPct == null) calibratedDeathPct = 12.7;
      signals.push({
        id: "age-mature",
        label: "Pair age (best 2x ranker, ROC 0.715)",
        featureValue: fmtAge(pairAgeHours) + " (>= 30d)",
        metric: "Death risk",
        ratePct: 12.7,
        baseRatePct: BASE_DEATH_PCT,
        lift: "0.18×",
        n: 204,
        confidence: "high",
        tone: "positive",
        note: "Mature pairs (>= 30d) rarely die (12.7% vs 69.1% base), though 2x pops are rarer than fresh launches.",
      });
    } else if (pairAgeHours < 24) {
      if (calibratedDeathPct == null) calibratedDeathPct = 87.6;
      signals.push({
        id: "age-fresh",
        label: "Pair age (best 2x ranker, ROC 0.715)",
        featureValue: fmtAge(pairAgeHours) + " (< 24h)",
        metric: "Death risk",
        ratePct: 87.6,
        baseRatePct: BASE_DEATH_PCT,
        lift: "1.27×",
        n: 700,
        confidence: "high",
        tone: "risk",
        note: "Fresh pairs (< 24h) drive most 2x volatility but carry an 87.6% death rate.",
      });
    } else {
      signals.push({
        id: "age-mid",
        label: "Pair age (best 2x ranker, ROC 0.715)",
        featureValue: fmtAge(pairAgeHours) + " (1–30d)",
        metric: "Base 2x rate",
        ratePct: BASE_2X_PCT,
        baseRatePct: BASE_2X_PCT,
        lift: "1.00×",
        n: 130,
        confidence: "high",
        tone: "neutral",
        note: "Intermediate pair age (1–30d) sits between fresh-launch volatility and mature-pair stability.",
      });
    }
  }

  if (input.entryMcapUsd != null && input.entryMcapUsd >= 100_000) {
    signals.push({
      id: "mc-100k",
      label: "Entry MC >= $100K",
      featureValue: "$" + Math.round(input.entryMcapUsd / 1000) + "K",
      metric: "Death risk",
      ratePct: 22.4,
      baseRatePct: BASE_DEATH_PCT,
      lift: "0.32×",
      n: 161,
      confidence: "high",
      tone: "positive",
      note: "Larger entry caps (>= $100K) show much lower death rates (22.4% vs 69.1% base).",
    });
  }

  if (input.intelWalletCount >= 3) {
    calibrated2xPct = 33.1;
    signals.push({
      id: "intel-3",
      label: "Multi-wallet intel >= 3",
      featureValue: input.intelWalletCount + " wallets",
      metric: "2x rate",
      ratePct: 33.1,
      baseRatePct: BASE_2X_PCT,
      lift: "1.28×",
      n: 239,
      confidence: "high",
      tone: "positive",
      note: "Holds after controlling for MC and momentum (z = +2.32), but death rate is still 85.4% (volatility proxy).",
    });
  }

  if (input.waitedLock) {
    calibrated2xPct = 45.3;
    signals.push({
      id: "waited-lock",
      label: "Waited lock (conf80_ready pre-lock)",
      featureValue: "Waited before lock",
      metric: "2x rate",
      ratePct: 45.3,
      baseRatePct: BASE_2X_PCT,
      lift: "1.75×",
      n: 95,
      confidence: "low",
      tone: "positive",
      note: "Strongest historical 2x lift (45.3% vs 25.8% base; ~1.9× raw lift vs direct locks), but n=95 (<100, low confidence) and 81.1% death rate.",
    });
  }

  const rawDeathPct = input.rawForecastDrop70Pct6h;
  const calibrationNote =
    rawDeathPct != null && calibratedDeathPct != null
      ? "Research audit (24 Dec) flagged 15–17 pp death-risk miscalibration in uncalibrated models. Single-feature calibrated death rate: " + calibratedDeathPct.toFixed(1) + "% vs uncalibrated 6h drop-70% estimate " + rawDeathPct.toFixed(0) + "%."
      : "Research audit (24 Dec) flagged 15–17 pp death-risk miscalibration in uncalibrated models; single-feature empirical brackets are shown instead of a stacked logistic score.";

  return {
    cohortNote: "Historical descriptive probabilities from conf80_locks (n = 1,034 with >= 6h follow-up, 18–24 Dec 2026). Base rates: 2x = 25.8%, Death = 69.1%. Not financial advice.",
    calibrationNote,
    modelNote: "Single-feature empirical signals only: a 12-feature L2 logistic model failed to beat pair age for 2x (0.630 vs 0.715 ROC-AUC) or entry momentum for death (0.843 vs 0.851 ROC-AUC). Excludes stage labels and dex_paid.",
    pairAgeHours,
    entryMomentum: input.entryMomentum,
    entryMcap: input.entryMcapUsd,
    intelWallets: input.intelWalletCount,
    waitedLock: input.waitedLock,
    calibratedDeathPct,
    rawDeathPct,
    calibrated2xPct,
    signals,
  };
}