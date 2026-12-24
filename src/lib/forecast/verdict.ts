/**
 * Deterministic verdict for the Risk-First Forecast card (CRY-212).
 * The verdict is computed in code from the card's numbers; the LLM only explains it.
 * Pure module (no server-only imports) so it can be unit tested.
 */
import { createHash } from "node:crypto";
import type { ConfidenceLevel, TokenForecastV3 } from "./compute-v3";

export type VerdictLevel = "ALERT" | "CAUTIOUS" | "CHILL" | "CONFIDENT";

/**
 * Verdict thresholds, tuned to the v3 base rates (/workspace/keel-forecast/v3/REPORT.md):
 *  - drop70_6h base rate 44.7% (fresh stage 55.9%, lock MC >= $100k 8.3%, revival 4.5%).
 *  - drop70_1h KM base ~21% (S(1h) = 78.7%); calibration shows 1h predictions of ~5-14% observed 18-26%,
 *    so a predicted 1h crash >= 15% already means roughly a 1-in-4 chance of a -70% move within the hour.
 *  - Only intel >= 3 wallets at lock is a validated upside signal (23.9% vs 16.6% 2x rate, 1.44x lift, n=402).
 *
 *  - Confirmed-dip depth table (return to prior high): 25-35% -> 54.3% (n=414), 35-50% -> 39.0% (n=420),
 *    50-70% -> 20.0% (n=404), 70%+ -> 4.9% (n=510). Dips of 50%+ recover only ~1 time in 5 or less, so a token
 *    still sitting in such a dip is treated as high risk even when its lock-time crash estimate is low.
 *
 * Rules, evaluated in order:
 *  1. ALERT    : 6h crash >= 60%, or 1h crash >= 15%,
 *                or an ACTIVE (not yet reclaimed) confirmed dip of >= 50% depth,
 *                or an ACTIVE confirmed dip of >= 35% depth whose historical return-to-prior-high rate is <= 25%.
 *                (Reclaimed dips never trigger this: the dip is over.)
 *  2. CAUTIOUS : 6h crash >= 25%, or the 6h crash estimate is low confidence.
 *  3. CONFIDENT: otherwise (6h crash < 25%) and intel >= 3 wallets at lock is active.
 *  4. CHILL    : otherwise (6h crash < 25%, no validated upside signal).
 * "Confident" never means a buy signal: v4 showed lock-time entry rules lost money after costs.
 */
export const VERDICT_THRESHOLDS = {
  alertCrash6h: 0.6,
  alertCrash1h: 0.15,
  cautiousCrash6h: 0.25,
  /** Active dip at least this deep -> ALERT (depth-table recovery 20.0% for 50-70%, 4.9% for 70%+). */
  alertActiveDipDepthPct: 50,
  /** Active dip at least this deep AND recovery rate <= alertActiveDipRecoveryMax -> ALERT. */
  alertActiveDipPoorRecoveryDepthPct: 35,
  alertActiveDipRecoveryMax: 0.25,
} as const;

/** Returns the dip-based ALERT reason, or null when the dip rule does not fire. */
export function activeDipAlertReason(f: TokenForecastV3): string | null {
  const dip = f.dipRecovery;
  if (!dip || dip.recoveredAlready || !dip.active) return null;
  const t = VERDICT_THRESHOLDS;
  const depth = Math.round(dip.depthPct);
  if (dip.depthPct >= t.alertActiveDipDepthPct) {
    return `active ${depth}% dip not yet reclaimed (dips this deep historically returned to the prior high only ${pc(dip.pReturnPriorHigh)} of the time)`;
  }
  if (dip.depthPct >= t.alertActiveDipPoorRecoveryDepthPct && dip.pReturnPriorHigh <= t.alertActiveDipRecoveryMax) {
    return `active ${depth}% dip not yet reclaimed, with only ${pc(dip.pReturnPriorHigh)} historical return to the prior high`;
  }
  return null;
}

export interface Verdict {
  level: VerdictLevel;
  label: string;
  reason: string;
}

export const VERDICT_LABEL: Record<VerdictLevel, string> = {
  ALERT: "Alert",
  CAUTIOUS: "Cautious",
  CHILL: "Chill",
  CONFIDENT: "Confident",
};

const pc = (p: number) => `${(p * 100).toFixed(1)}%`;

export function computeVerdict(f: TokenForecastV3): Verdict | null {
  if (f.status !== "ok" || !f.risk6h || !f.risk1h) return null;
  const c6 = f.risk6h.pDrop70;
  const c1 = f.risk1h.pDrop70;
  const t = VERDICT_THRESHOLDS;
  let level: VerdictLevel;
  let reason: string;
  const dipReason = activeDipAlertReason(f);
  if (c6 >= t.alertCrash6h || c1 >= t.alertCrash1h || dipReason) {
    level = "ALERT";
    const crashReason = c6 >= t.alertCrash6h
      ? `6h crash risk ${pc(c6)} is at or above ${pc(t.alertCrash6h)}`
      : c1 >= t.alertCrash1h
        ? `1h crash risk ${pc(c1)} is at or above ${pc(t.alertCrash1h)}`
        : null;
    reason = [crashReason, dipReason].filter(Boolean).join("; ");
  } else if (c6 >= t.cautiousCrash6h || f.risk6h.confidence === "low") {
    level = "CAUTIOUS";
    reason = c6 >= t.cautiousCrash6h
      ? `6h crash risk ${pc(c6)} is between ${pc(t.cautiousCrash6h)} and ${pc(t.alertCrash6h)}`
      : "6h crash estimate is low confidence";
  } else if (f.intelSignal.active) {
    level = "CONFIDENT";
    reason = `6h crash risk ${pc(c6)} is below ${pc(t.cautiousCrash6h)} and intel ≥${f.intelSignal.minWallets} wallets is active`;
  } else {
    level = "CHILL";
    reason = `6h crash risk ${pc(c6)} is below ${pc(t.cautiousCrash6h)}, no validated upside signal`;
  }
  return { level, label: VERDICT_LABEL[level], reason };
}

const r1 = (p: number) => Math.round(p * 1000) / 10; // probability -> percent, 1 decimal
const r0 = (x: number) => Math.round(x);
const dd = (mult: number) => Math.round((mult - 1) * 100);

/** Compact, rounded view of the card numbers sent to the LLM (and hashed for the cache key). */
export function commentaryInput(f: TokenForecastV3, v: Verdict) {
  const dip = f.dipRecovery;
  const ddRow = (d: NonNullable<TokenForecastV3["drawdown"]>["h1"]) => ({
    worst10pct: dd(d.p10), typical: dd(d.p50), best10pct: dd(d.p90), n: d.n, confidence: d.confidence,
  });
  return {
    verdict: v.level,
    verdictReason: v.reason,
    stageAtLock: f.archetypeAtT0,
    crashRiskDrop70Pct: {
      h1: { pct: r1(f.risk1h!.pDrop70), n: f.risk1h!.n, confidence: f.risk1h!.confidence },
      h6: { pct: r1(f.risk6h!.pDrop70), n: f.risk6h!.n, confidence: f.risk6h!.confidence },
      h24: { pct: r1(f.risk24h!.pDrop70), n: f.risk24h!.n, confidence: f.risk24h!.confidence, drifting: true },
    },
    survival6hPct: r1(f.risk6h!.pSurvival),
    dipRecovery: dip
      ? {
          status: dip.recoveredAlready ? "already reclaimed prior high" : "active dip",
          depthPct: r0(dip.depthPct),
          depthBucket: dip.depthBucket,
          historicalReturnToPriorHighPct: r1(dip.pReturnPriorHigh),
          depthTableReturnPct: r1(dip.tableReturnRate),
          medianRecoveryMin: dip.medianRecoveryMin,
          n: dip.n,
          confidence: dip.confidence,
        }
      : null,
    drawdownFromLockPct: f.drawdown
      ? {
          bucket: f.drawdown.h6.bucketLabel,
          h1: ddRow(f.drawdown.h1),
          h6: ddRow(f.drawdown.h6),
          h24: ddRow(f.drawdown.h24),
        }
      : null,
    intelUpsideSignal: {
      active: f.intelSignal.active,
      walletsAtLock: f.intelSignal.walletsAtT0,
      minWallets: f.intelSignal.minWallets,
      historical2xRatePct: r1(f.intelSignal.rate),
      base2xRatePct: r1(f.intelSignal.baseRate),
      n: f.intelSignal.n,
      confidence: f.intelSignal.confidence,
    },
    expectedWaves: f.waves
      ? { value: Math.round(f.waves.expectedWaves * 100) / 100, n: f.waves.n, confidence: f.waves.confidence }
      : null,
  };
}

export type CommentaryInput = ReturnType<typeof commentaryInput>;

/**
 * Cache key: verdict + inputs bucketed coarsely so small wiggles don't trigger a new paid call.
 * Probabilities are bucketed to 5-point bands, dip depth to 5 points, drawdowns to 5 points.
 */
export function commentaryCacheKey(mint: string, input: CommentaryInput): string {
  const b5 = (x: number) => Math.round(x / 5);
  const key = {
    v: input.verdict,
    s: input.stageAtLock,
    c1: b5(input.crashRiskDrop70Pct.h1.pct),
    c6: b5(input.crashRiskDrop70Pct.h6.pct),
    c6conf: input.crashRiskDrop70Pct.h6.confidence,
    dip: input.dipRecovery
      ? [input.dipRecovery.status, b5(input.dipRecovery.depthPct), b5(input.dipRecovery.historicalReturnToPriorHighPct), input.dipRecovery.confidence]
      : null,
    dd6: input.drawdownFromLockPct ? b5(input.drawdownFromLockPct.h6.typical) : null,
    intel: [input.intelUpsideSignal.active, input.intelUpsideSignal.walletsAtLock],
  };
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 20);
  return `${mint}:${hash}`;
}

/** Deterministic fallback sentence shown when the AI call fails, times out or is rejected. */
export function templateCommentary(f: TokenForecastV3, v: Verdict): string {
  const c6 = pc(f.risk6h!.pDrop70);
  const c1 = pc(f.risk1h!.pDrop70);
  const low = f.risk6h!.confidence === "low" ? " (low confidence)" : "";
  const dip = f.dipRecovery;
  const dipTxt = dip
    ? ` Dips of about ${r0(dip.depthPct)}% historically returned to the prior high ${pc(dip.pReturnPriorHigh)} of the time${dip.confidence === "low" ? " (low confidence)" : ""}.`
    : "";
  switch (v.level) {
    case "ALERT": {
      const dipAlert = activeDipAlertReason(f);
      if (dipAlert && dip && f.risk6h!.pDrop70 < VERDICT_THRESHOLDS.alertCrash6h && f.risk1h!.pDrop70 < VERDICT_THRESHOLDS.alertCrash1h) {
        return `Alert: this token is in an active ${r0(dip.depthPct)}% dip that hasn't reclaimed its prior high, and dips of about ${r0(dip.depthPct)}% historically returned to the prior high only ${pc(dip.pReturnPriorHigh)} of the time${dip.confidence === "low" ? " (low confidence)" : ""}. Its 6h crash estimate is ${c6}${low}. Treat this as high risk: small size, and don't count on a recovery.`;
      }
      return `High crash risk: ${c6} chance of a −70% crash within 6h${low} (${c1} within 1h).${dipTxt}${dipAlert ? " It is also in a deep active dip that hasn't reclaimed its prior high." : ""} Treat this as high risk: small size, and take profits quickly if it runs.`;
    }
    case "CAUTIOUS":
      return `Moderate or uncertain risk: ${c6} chance of a −70% crash within 6h${low}.${dipTxt} Keep size modest and don't assume a dip will recover.`;
    case "CHILL":
      return `Lower crash risk: ${c6} chance of a −70% crash within 6h${low}, but no validated upside signal is active.${dipTxt} Stable-looking, but don't expect a moonshot.`;
    case "CONFIDENT":
      return `Lower crash risk: ${c6} chance of a −70% crash within 6h${low}, and the intel ≥${f.intelSignal.minWallets} wallets upside signal is active (historical 2x rate ${pc(f.intelSignal.rate)} vs ${pc(f.intelSignal.baseRate)} base).${dipTxt} Still only a probability edge, not a guarantee.`;
  }
}

const NUM_RE = /-?\d+(?:\.\d+)?/g;

function collectNumbers(x: unknown, out: Set<string>) {
  if (typeof x === "number" && Number.isFinite(x)) {
    out.add(String(Math.abs(x)));
    out.add(String(Math.abs(Math.round(x))));
    out.add(Math.abs(x).toFixed(1).replace(/\.0$/, ""));
  } else if (typeof x === "string") {
    for (const m of x.match(NUM_RE) ?? []) out.add(String(Math.abs(Number(m))));
  } else if (Array.isArray(x)) x.forEach((y) => collectNumbers(y, out));
  else if (x && typeof x === "object") Object.values(x).forEach((y) => collectNumbers(y, out));
}

const FORBIDDEN: Record<VerdictLevel, RegExp> = {
  ALERT: /\b(confident|safe|low[- ]risk|relaxed|chill)\b/i,
  CAUTIOUS: /\b(confident|safe bet|guaranteed)\b/i,
  CHILL: /\b(alert|danger|high[- ]risk|confident)\b/i,
  CONFIDENT: /\b(alert|danger|high[- ]risk|guaranteed|sure thing)\b/i,
};

/**
 * Guardrail: reject commentary that invents numbers, contradicts the verdict, gives price targets,
 * or omits a low-confidence caveat when a key input is low confidence. Returns null if OK, else reason.
 */
export function validateCommentary(text: string, input: CommentaryInput): string | null {
  const t = text.trim();
  if (t.length < 40) return "too_short";
  if (t.length > 700) return "too_long";
  const sentences = t.split(/[.!?](?:\s|$)/).filter((s) => s.trim().length > 0).length;
  if (sentences > 4) return "too_many_sentences";
  if (/\$\s?\d/.test(t)) return "price_target";
  const saysNoSignal = /no (validated |active )?(upside|intel) signal|upside signal (is )?(not active|inactive)|intel signal (is )?(not active|inactive)/i.test(t);
  const saysSignal = /(upside|intel) signal (is |was )?active|active (upside|intel) signal|validated upside signal (is )?active/i.test(t) && !saysNoSignal;
  if (input.intelUpsideSignal.active && saysNoSignal) return "intel_mismatch";
  if (!input.intelUpsideSignal.active && saysSignal) return "intel_mismatch";
  if (/\b(buy|sell) (now|it|this)\b/i.test(t)) return "trade_instruction";
  if (FORBIDDEN[input.verdict].test(t.replace(/\b(not|never|no) (a |an )?(confident|safe|low[- ]risk|guarantee\w*|sure thing|chill|alert|danger\w*|high[- ]risk|relaxed)\b/gi, ""))) return "contradicts_verdict";
  const allowed = new Set<string>();
  collectNumbers(input, allowed);
  // Horizon labels and generic constants the prompt itself uses.
  ["1", "6", "24", "70", "3", "2", "10", "100"].forEach((n) => allowed.add(n));
  for (const m of t.match(NUM_RE) ?? []) {
    const n = Math.abs(Number(m));
    const key = String(n);
    const key1 = n.toFixed(1).replace(/\.0$/, "");
    if (!allowed.has(key) && !allowed.has(key1) && !allowed.has(String(Math.round(n)))) return `invented_number:${m}`;
  }
  const lowKey = input.crashRiskDrop70Pct.h6.confidence === "low" || input.dipRecovery?.confidence === "low";
  if (lowKey && !/low[- ]confidence|limited (data|sample)|small sample|few (similar )?tokens/i.test(t)) return "missing_low_confidence";
  return null;
}

export function confidenceOf(x: { confidence: ConfidenceLevel } | null | undefined) {
  return x?.confidence ?? null;
}
