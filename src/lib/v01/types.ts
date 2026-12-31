import type {LegacyBuyerScope} from "./feed-buy-evidence";
/** Shared types for Pipzo V0.1 (selected-wallet premium Keel view). */

export type V01SelectedWallet = {
  address: string;
  label: string;
  notes: string | null;
  enabled: boolean;
  addedAt: number;
  buyMintCount?: number;
};

export type V01AvailableWallet = {
  address: string;
  label: string;
  enabled: boolean;
  lastIngestAt: number | null;
  selected: boolean;
};

export type V01QualityLevel = "green" | "amber" | "red";

export type V01DataQuality = {
  level: V01QualityLevel;
  label: string;
  quoteAgeSec: number | null;
  missingFields: string[];
};

export type V01TokenCard = {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  seenAt: number | null;
  pairCreatedAt: number | null;
  mcap: number | null;
  priceAt: number | null;
  liqUsd: number | null;
  volH1: number | null;
  confidence: number | null;
  status: string;
  graduated: boolean;
  preGrad: boolean;
  below5k: boolean;
  running: boolean;
  lock: {
    at: number;
    conf: number;
    entry: number | null;
    peak: number | null;
    hit2x: boolean;
    relock: boolean;
    entryMomentum: number | null;
    entrySafety: number | null;
    entryFlow: number | null;
    waitedLock: boolean;
  } | null;
  intel: {
    at: number;
    entry: number | null;
    source: string | null;
    walletCount: number;
  } | null;
  basis: "lock" | "intel" | "seen" | null;
  baseMcap: number | null;
  nowX: number | null;
  peakX: number | null;
  smartCount: number | null;
  kolCount: number | null;
  holders: number | null;
  deepnetsVerdict: string | null;
  selectedBuyers: { wallet: string; label: string; at: number | null; sol: number | null }[];
  selectedBuyerScope?:LegacyBuyerScope;
  quality: V01DataQuality;
};

export type V01Stats = {
  totalTracked: number;
  above5k: number;
  below5k: number;
  unpriced: number;
  lockedCount: number;
  runningCount: number;
  intelCount: number;
  winCount: number;
  lossCount: number;
  resolvedCount: number;
  winRatePct: number | null;
  hit2xCount: number;
  hit3xCount: number;
  hit5xCount: number;
  medianPeakX: number | null;
  bestPeakX: number | null;
  bestMint: string | null;
  bestSymbol: string | null;
};

export type V01FeedQualitySummary = {
  level: V01QualityLevel;
  fresh15m: number;
  fresh2h: number;
  staleOrMissing: number;
  totalActive: number;
  freshPct: number;
};

export type LegacyCohortScope={sampled:number;cap:number;capped:boolean;asOf:number};
export type V01FeedResponse = {
  generatedAt: number;
  selectedWallets: V01SelectedWallet[];
  stats: V01Stats;
  quality: V01FeedQualitySummary;
  running: V01TokenCard[];
  items: V01TokenCard[];
  totalMatching: number;
  scope?:LegacyCohortScope;
  tab: "active" | "locked" | "intel" | "below5k";
};

export type V01SignalRow = {
  id: string;
  label: string;
  featureValue: string;
  metric: string;
  ratePct: number;
  baseRatePct: number;
  lift: string;
  n: number;
  confidence: "high" | "low";
  tone: "positive" | "neutral" | "risk";
  note: string;
};

export type V01ForecastSignals = {
  cohortNote: string;
  calibrationNote: string;
  modelNote: string;
  pairAgeHours: number | null;
  entryMomentum: number | null;
  entryMcap: number | null;
  intelWallets: number;
  waitedLock: boolean;
  calibratedDeathPct: number | null;
  rawDeathPct: number | null;
  calibrated2xPct: number | null;
  signals: V01SignalRow[];
};

export type V01AiVerdict = {
  id: number;
  mint: string;
  createdAt: number;
  trigger: string;
  model: string;
  verdict: "STRONG" | "WATCH" | "CAUTIOUS" | "AVOID";
  conviction: number | null;
  summary: string;
  storyArc: string | null;
  bullPoints: string[];
  riskFlags: string[];
  nextWatch: string | null;
  snapshotCount: number;
  latestSnapshotAt: number | null;
  mcapAtVerdict: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
};

export type V01AiCostEstimate = {
  enabled: boolean;
  envFlag: string;
  model: string;
  fallbackModel: string;
  estPromptTokens: number;
  estCompletionTokens: number;
  estCostPerCallUsd: number;
  dailyCap: number;
  estDailyCostAtCapUsd: number;
  todayCalls: number;
  note: string;
};

/** Public read display only. Unknown usage never renders as zero. */
export type V01PublicAiCostEstimate=Omit<V01AiCostEstimate,"todayCalls">&{todayCalls:number|null;usageAvailable:boolean};
