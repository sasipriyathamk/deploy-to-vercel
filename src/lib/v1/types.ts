/** Shared types for Pipzo V1 (Combined Token Read). */
import type { V01AiCostEstimate, V01AiVerdict, V01FeedQualitySummary, V01SelectedWallet, V01Stats, V01TokenCard, LegacyCohortScope } from "@/lib/v01/types";

export type V1RunPhase =
  | "early_first_leg"
  | "pullback_dip"
  | "reclaim"
  | "new_high"
  | "distribution"
  | "dead_bleeding"
  | "insufficient_data";

export type V1RunState = {
  legCount: number;
  phase: V1RunPhase;
  phaseLabel: string;
  athMcap: number | null;
  athAt: number | null;
  currentMcap: number | null;
  drawdownFromAthPct: number | null;
  lastSwingHigh: number | null;
  drawdownFromSwingHighPct: number | null;
  hoursSinceAth: number | null;
  snapshotCount: number;
  summary: string;
};

export type V1TrueAgeBucket =
  | "fresh_<1h"
  | "young_1-6h"
  | "day_6-24h"
  | "week_1-7d"
  | "old_7d+"
  | "unknown";

export type V1TrueAge = {
  trueCreatedAt: number | null;
  trueAgeHours: number | null;
  keelSeenAt: number | null;
  keelSeenAgeHours: number | null;
  ageGapHours: number | null;
  creationSource: string | null;
  bucket: V1TrueAgeBucket;
  label: string;
};

export type V1PriorLaunch = {
  mint: string;
  symbol: string | null;
  mcapUsd: number | null;
  peakMcapUsd: number | null;
  createdAt: number | null;
  status: "1m+" | "100k+" | "alive" | "dead_or_rug" | "unknown";
};

export type V1DevProfile = {
  devWallet: string | null;
  totalLaunches: number | null;
  priorChecked: number;
  ruggedOrDead: number;
  reached100k: number;
  reached1m: number;
  serialLauncher: boolean;
  devHoldPct: number | null;
  devSoldOut: boolean | null;
  devRuggedFlag: boolean;
  gmgnRugRatio: number | null;
  launchpad: string | null;
  priorTokens: V1PriorLaunch[];
  fetchedAt: number | null;
  summary: string;
};

export type V1ThesisRead = {
  thesisScore: number | null; // 0..100, market-cap independent
  ceilingLowUsd: number | null;
  ceilingHighUsd: number | null;
  ceilingLabel: string | null;
  reasoning: string;
  verdict: "STRONG" | "WATCH" | "CAUTIOUS" | "AVOID";
  conviction: number | null;
  model: string;
  createdAt: number;
  isQualitativeUnbacktested: true;
};

export type V1VerdictTier = "STRONG" | "WATCH" | "CAUTIOUS" | "AVOID";

export type V1CombinedRead = {
  verdict: V1VerdictTier;
  score: number; // 0..100
  headline: string;
  agreements: string[];
  conflicts: string[];
  guardrailTriggered: string | null;
  historicalBaseRate: {
    tier: V1VerdictTier;
    oos2xPct: number | null;
    oos15xPct: number | null;
    oosDeathPct: number | null;
    n: number;
    lowConf: boolean;
    note: string;
  };
};

export type V1TokenCard = V01TokenCard & {
  trueAge: V1TrueAge;
  dev: V1DevProfile;
  runState: V1RunState;
  thesis: V1ThesisRead | null;
  combined: V1CombinedRead;
};

export type V1FeedResponse = {
  generatedAt: number;
  selectedWallets: V01SelectedWallet[];
  stats: V01Stats;
  quality: V01FeedQualitySummary;
  running: V1TokenCard[];
  items: V1TokenCard[];
  totalMatching: number;
  scope?:LegacyCohortScope;
  evaluation?:{baseMatching:number;evaluated:number;cap:number;capped:boolean;displayed:number};
  tab: "active" | "locked" | "intel" | "below5k";
  verdictCounts: Record<V1VerdictTier, number>;
  aiEstimate: V01AiCostEstimate;
};

export type V1LatestVerdictInfo = V01AiVerdict;
