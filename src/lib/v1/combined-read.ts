/**
 * Pipzo V1 Combined Read Engine.
 *
 * Uses ONLY layers that beat baselines on walk-forward OOS (n=413, 24h purge):
 * 1. Run-State (phase, drawdown from ATH, hours since ATH) — OOS AUC(surv)=0.864
 * 2. True Token Age (from on-chain/GMGN/DexScreener creation time) — OOS AUC(2x)=0.735
 * 3. Smart Wallet Survival Anchor — OOS AUC(surv)=0.740 (reduces death risk, NOT a 2x signal)
 *
 * Dropped from predictive score weights (failed to beat OOS baselines):
 * - Pre-lock theses count, continuous dev_hold_rate / rug_ratio / creator_created.
 *
 * Extreme dev risk flags (Rugcheck rugged=true, or >=60% rugged across >=3 verified prior launches)
 * are applied as explicit Risk Guardrails, clearly labeled as safety overrides rather than backtested 2x weights.
 */
import type { V1CombinedRead, V1DevProfile, V1RunState, V1ThesisRead, V1TrueAge, V1VerdictTier } from "./types";

const OOS_BASE_RATES: Record<
  V1VerdictTier,
  { oos2xPct: number; oos15xPct: number; oosDeathPct: number; n: number; lowConf: boolean; note: string }
> = {
  STRONG: {
    oos2xPct: 28.0,
    oos15xPct: 43.9,
    oosDeathPct: 23.2,
    n: 82,
    lowConf: true,
    note: "Mid-run OOS (n=82, low conf <100): 28.0% fwd 2x [18.3–39.0%], 23.2% fwd death. Lock-time OOS (n=289): 31.1% 2x.",
  },
  WATCH: {
    oos2xPct: 19.1,
    oos15xPct: 27.7,
    oosDeathPct: 29.8,
    n: 47,
    lowConf: true,
    note: "Mid-run OOS (n=47, low conf <100): 19.1% fwd 2x [8.5–31.9%], 29.8% fwd death.",
  },
  CAUTIOUS: {
    oos2xPct: 9.6,
    oos15xPct: 20.5,
    oosDeathPct: 8.4,
    n: 83,
    lowConf: true,
    note: "Mid-run OOS (n=83, low conf <100): 9.6% fwd 2x [3.6–16.9%], 8.4% fwd death (often older/slower tokens).",
  },
  AVOID: {
    oos2xPct: 6.0,
    oos15xPct: 15.4,
    oosDeathPct: 76.6,
    n: 201,
    lowConf: false,
    note: "Mid-run OOS (n=201): 6.0% fwd 2x [2.5–9.5%], 76.6% fwd death [70.6–82.6%].",
  },
};

export type CombinedReadInput = {
  confidence: number | null;
  smartCount: number | null;
  kolCount: number | null;
  mcap: number | null;
  below5k: boolean;
  trueAge: V1TrueAge;
  dev: V1DevProfile;
  runState: V1RunState;
  thesis: V1ThesisRead | null;
};

export function buildV1CombinedRead(input: CombinedReadInput): V1CombinedRead {
  const { confidence, smartCount, kolCount, below5k, trueAge, dev, runState, thesis } = input;
  let score = 50;
  const agreements: string[] = [];
  const conflicts: string[] = [];

  // 1. Run-State Layer
  if (runState.phase === "dead_bleeding" || below5k) {
    score -= 40;
  } else if (runState.phase === "distribution") {
    score -= 12;
  } else if (runState.phase === "pullback_dip" || runState.phase === "reclaim") {
    score += 12;
    agreements.push(`${runState.phaseLabel} on ${runState.legCount === 1 ? "1st" : runState.legCount + "th"} leg (hist 20–21% fwd 2x, 18–21% death)`);
  } else if (runState.phase === "new_high") {
    score += 10;
    agreements.push(`Breaking to new high on leg ${runState.legCount}`);
  } else if (runState.phase === "early_first_leg") {
    score += 4;
    agreements.push("Early 1st leg — no deep pullback yet");
  }

  if (runState.drawdownFromAthPct != null) {
    if (runState.drawdownFromAthPct >= 75) score -= 25;
    else if (runState.drawdownFromAthPct >= 55) score -= 12;
    else if (runState.drawdownFromAthPct <= 35 && runState.phase !== "early_first_leg" && runState.phase !== "insufficient_data") {
      score += 6;
    }
  }

  if (runState.hoursSinceAth != null) {
    if (runState.hoursSinceAth >= 24) score -= 15;
    else if (runState.hoursSinceAth >= 6) score -= 6;
    else if (runState.hoursSinceAth <= 1.5) score += 6;
  }

  // 2. True Token Age Layer
  if (trueAge.trueAgeHours != null) {
    if (trueAge.trueAgeHours < 1) {
      score += 16;
      agreements.push("Fresh true age (<1h): highest 2x odds (33.9% hist), high death variance (75.7%)");
    } else if (trueAge.trueAgeHours < 6) {
      score += 8;
      agreements.push(`Young true age (${trueAge.label})`);
    } else if (trueAge.trueAgeHours < 24) {
      score += 6;
      agreements.push(`Under 24h old (${trueAge.label})`);
    } else if (trueAge.trueAgeHours < 168) {
      score += 2;
    } else {
      score -= 16;
      conflicts.push(`Old token (${trueAge.label} true age): historical 2x odds drop to 13.2% (0.51x lift)`);
    }
  }

  // 3. Smart Wallet Survival Anchor
  if (smartCount != null) {
    if (smartCount >= 3) {
      score += 6;
      agreements.push(`${smartCount} smart wallets (improves survival; does not guarantee 2x alone)`);
    } else if (smartCount === 0 && trueAge.trueAgeHours != null && trueAge.trueAgeHours < 2) {
      score -= 4;
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let verdict: V1VerdictTier = "WATCH";
  if (runState.phase === "dead_bleeding" || below5k || score < 35) verdict = "AVOID";
  else if (score >= 68) verdict = "STRONG";
  else if (score >= 52) verdict = "WATCH";
  else verdict = "CAUTIOUS";

  // Conflicts between raw Keel signals and reality
  const hasStrongRawSignals = (confidence ?? 0) >= 82 || (smartCount ?? 0) >= 4 || (kolCount ?? 0) >= 2;
  const rawSigStr = [
    confidence != null ? `${Math.round(confidence)} conf` : null,
    smartCount != null && smartCount > 0 ? `${smartCount} smart` : null,
    kolCount != null && kolCount > 0 ? `${kolCount} KOL` : null,
  ]
    .filter(Boolean)
    .join(", ");

  if (hasStrongRawSignals && (runState.phase === "dead_bleeding" || runState.phase === "distribution")) {
    conflicts.push(`Raw signals look strong (${rawSigStr}), but run-state is ${runState.phaseLabel.toLowerCase()} (-${Math.round(runState.drawdownFromAthPct ?? 0)}% from ATH)`);
  }
  if (runState.phase === "dead_bleeding" || below5k) {
    conflicts.push(below5k ? "Below $5K mcap floor (dead)" : `Down ${Math.round(runState.drawdownFromAthPct ?? 0)}% from ATH with no reclaim (81.1% hist death)`);
  } else if (runState.phase === "distribution") {
    conflicts.push(`Leg ${runState.legCount} in distribution (-${Math.round(runState.drawdownFromAthPct ?? 0)}% from ATH)`);
  }
  if (runState.hoursSinceAth != null && runState.hoursSinceAth >= 24) {
    conflicts.push(`Stale high (${Math.round(runState.hoursSinceAth)}h since ATH)`);
  }

  // Dev Risk Guardrails (explicitly labeled as safety overrides, not backtested 2x weights)
  let guardrailTriggered: string | null = null;
  if (dev.devRuggedFlag) {
    guardrailTriggered = "Rugcheck flagged token as RUGGED";
    verdict = "AVOID";
    conflicts.push("Risk guardrail: Rugcheck flagged token as rugged");
  } else if (dev.priorChecked >= 3 && dev.ruggedOrDead / dev.priorChecked >= 0.6) {
    const ratioStr = `${dev.ruggedOrDead} of ${dev.priorChecked} prior launches rugged/died`;
    guardrailTriggered = `Dev ${ratioStr}`;
    conflicts.push(`Dev history guardrail: ${ratioStr}`);
    if (runState.phase === "distribution" || runState.phase === "dead_bleeding") {
      verdict = "AVOID";
    } else if (verdict === "STRONG" || verdict === "WATCH") {
      verdict = "CAUTIOUS";
    }
  } else if (dev.serialLauncher) {
    conflicts.push(`Serial launcher (${dev.totalLaunches} launches on record)`);
  }

  if (dev.devHoldPct != null && dev.devHoldPct > 5) {
    conflicts.push(`Dev still holds ${dev.devHoldPct.toFixed(1)}% of supply (dump risk)`);
  } else if (dev.devSoldOut === true) {
    agreements.push("Dev wallet holds 0% (already exited)");
  }

  if (thesis?.thesisScore != null) {
    if (thesis.thesisScore >= 70) {
      agreements.push(`Thesis ${thesis.thesisScore}/100 (ceiling ${thesis.ceilingLabel ?? "n/a"}, qualitative)`);
    } else if (thesis.thesisScore <= 40) {
      conflicts.push(`Weak narrative thesis (${thesis.thesisScore}/100, qualitative)`);
    }
  }

  // Build concise, realistic plain-English headline
  const legLabel = runState.legCount >= 1 ? `${runState.legCount === 1 ? "1st" : runState.legCount === 2 ? "2nd" : runState.legCount === 3 ? "3rd" : runState.legCount + "th"} leg` : "fresh";
  let headline: string;
  const phasePhrase =
    runState.phase === "early_first_leg"
      ? "early 1st leg"
      : runState.phase === "insufficient_data"
        ? "fresh (no history yet)"
        : `${legLabel} ${runState.phaseLabel.toLowerCase()}`;

  if (verdict === "AVOID") {
    const reasons = [
      below5k ? "sub-$5K floor" : runState.phase === "dead_bleeding" ? `dead/bleeding (-${Math.round(runState.drawdownFromAthPct ?? 0)}% ATH)` : null,
      runState.phase === "distribution" ? `${legLabel} distribution` : null,
      guardrailTriggered,
    ].filter(Boolean);
    const body = reasons.length ? reasons.join(", ") : "weak combined structure";
    headline = (hasStrongRawSignals && rawSigStr ? `Signals (${rawSigStr}) masked by ${body}` : body.charAt(0).toUpperCase() + body.slice(1)) + " — AVOID.";
  } else if (verdict === "CAUTIOUS") {
    const reasons = [
      guardrailTriggered,
      trueAge.trueAgeHours != null && trueAge.trueAgeHours >= 168 ? `old token (${trueAge.label})` : null,
      runState.phase === "distribution" ? `${legLabel} distribution` : null,
      runState.hoursSinceAth != null && runState.hoursSinceAth >= 24 ? `stale high (${Math.round(runState.hoursSinceAth)}h)` : null,
    ].filter(Boolean);
    const body = reasons.length ? reasons.join(", ") : "mixed layers";
    headline = (hasStrongRawSignals && rawSigStr ? `Signals (${rawSigStr}), but ${body}` : body.charAt(0).toUpperCase() + body.slice(1)) + " — CAUTIOUS.";
  } else if (verdict === "STRONG") {
    const parts = [
      trueAge.trueAgeHours != null ? `True age ${trueAge.label}` : null,
      phasePhrase,
      smartCount != null && smartCount >= 3 ? `${smartCount} smart anchor` : null,
      thesis?.ceilingLabel ? `thesis ceiling ${thesis.ceilingLabel}` : null,
    ].filter(Boolean);
    headline = parts.join(" · ") + " — STRONG setup.";
  } else {
    const parts = [
      trueAge.trueAgeHours != null ? `Age ${trueAge.label}` : null,
      phasePhrase,
      rawSigStr || null,
    ].filter(Boolean);
    headline = (parts.length ? parts.join(" · ") : "Developing structure") + " — WATCH.";
  }

  return {
    verdict,
    score,
    headline,
    agreements,
    conflicts,
    guardrailTriggered,
    historicalBaseRate: {
      tier: verdict,
      ...OOS_BASE_RATES[verdict],
    },
  };
}
