/**
 * Wallet-follow thresholds — the ONE place to tune this module.
 * Completely separate from Keel's tokens / conf80 / signals config.
 */
export const WALLET_FOLLOW_CONFIG = {
  version: "wf-v1",
  /** Archive (kept, hidden by default) when MC at his first buy is below this. */
  archiveBelowMcapUsd: 7_000,
  /** Pump-style launches have 1B supply; entry MC is estimated with this until DexScreener gives a real supply. */
  assumedSupply: 1_000_000_000,

  // Behavioral gate (zero extra API). From the wallet analysis: 61% green, 0 rugs.
  dustBelowSol: 0.2, // first buy below this = probe, drop
  ignoreBelowSol: 0.6, // 0.2–0.6 first buy = ignore
  convictionSol: 1.2, // first buy >= this = candidate immediately
  holdConfirmMs: 2 * 60_000, // 0.6–1.2 SOL needs a repeat buy OR still holding after this
  strongBagSol: 3, // total bag >= this = strong (9/9 green)
  exitedFraction: 0.9, // sold >= 90% of bought tokens = wallet exited
  pendingMaxMs: 30 * 60_000, // 0.6–1.2 tokens stuck pending beyond this get rejected
  mevExitMs: 30_000, // fully exited within 30s of first buy = sandwich/MEV flip, uncopyable → ignore
  addMaxChasePct: 20, // a repeat buy counts only if it is a dip or a < +20% chase vs his first fill

  // Confluence (data from the same DexScreener batch, no extra calls).
  minBuysM5: 10,
  minBuysH1: 40,
  confluenceMaxWaitMs: 30 * 60_000,

  // Cheap checks, survivors only.
  rugcheckRejectAbove: 80, // RugCheck normalised risk (higher = riskier)
  devRugRatioReject: 0.3, // GMGN creator rug ratio
  serialDevLabel: 20, // GMGN creator token count
  graduatedMinLiqUsd: 1_000, // liq 0 on a pump curve is normal; only graduated pairs need liquidity

  // Quick-flip targets (he scalps, median hold ~3 min).
  flipTargetsPct: [20, 25, 50], // no 2x target (only ~1% of his trades hit 2x)
  sweetSpotMcapUsd: [15_000, 30_000] as const, // entry MC band that was 80% green
  exitPlan: {
    tp1Pct: 20, // TP1 +20–25%
    tp1HighPct: 25,
    tp2Pct: 50,
    stopPct: -15,
    hardStopPct: -25,
    maxHoldMs: 30 * 60_000, // default max hold
    hardCapMs: 60 * 60_000, // mark 'stale' after this
  },
  earlyMomentumBuysM5: 25,

  // Survivors: his buys (gate passed or not, MC >= archive cutoff) still alive after he exits.
  survivor: {
    minAgeMs: 30 * 60_000, // look 30m+ after his first buy
    maxAgeMs: 24 * 60 * 60_000, // stop re-checking after 24h
    recheckMs: 12 * 60_000, // slow cadence
    minMcapUsd: 15_000, // alive = MC >= his entry MC OR >= this
    floorMcapUsd: 7_000,
    minBuysM5: 3, // buyers continuing
    minBuysH1: 20,
    perRun: 60, // DexScreener batch of 30 → 2 calls per tick
    gmgnPerRun: 2, // shares the wf GMGN sub-budget
    gmgnEveryMs: 30 * 60_000,
    keelHighConfidence: 80,
    /** Survivors at Keel 80+ are handed to the main Keel pipeline (status 'seen' + enrich_t0) tagged with this. */
    handoffLabel: "Sandwich",
    handoffPerRun: 3,
  },

  // Budgets (separate from the main poll).
  heliusPageLimit: 100,
  heliusPagesPerRun: 5,
  heliusCallsPerHour: 45, // he does ~13k sigs/day (peak 22:00–03:00 IST); 5×100 per 10-min tick covers ~55 min of peak flow
  heliusPauseMsOn429: 10 * 60_000,
  gmgnCallsPerHour: 30, // sub-budget inside Keel's existing 140/hr GMGN cap
  gmgnGlobalReserve: 25, // never use GMGN when fewer than this remain in the 140/hr cap
  gmgnPerRun: 4,
  checksPerRun: 6,
  dexBatchesPerRun: 3, // 30 mints per DexScreener call
  trackForMs: 24 * 60 * 60_000, // refresh market data for 24h after his first buy
  runBudgetMs: 50_000,
} as const;

export type WalletFollowConfig = typeof WALLET_FOLLOW_CONFIG;
