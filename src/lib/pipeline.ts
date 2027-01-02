import {prioritizeRpcBacklog} from "@/lib/logic/queue";
import {archiveConfirmedDormant} from "@/lib/signals/dormancy";
import { rpcUrl } from "@/lib/budgets";
import { ParseRpcDiagnostic, type ParseRpcMethods } from "@/lib/logic/parse-rpc-diagnostic";
import { flushAlerts } from "@/lib/alerts/telegram";
import { multiIntelMints } from "@/lib/multi-intel";
import { runShadowVerdictBatch } from "@/lib/ai/run";
import type { AppDb } from "@/lib/db/index";
import {
  archiveCandidates,
  backfillOrphanMints,
  claimJobs,
  countPendingJobs,
  deferJob,
  enabledWallets,
  enqueueJob,
  enqueueMintJobIfAbsent,
  enqueueTradeRecheck,
  failJob,
  finishJob,
  gainRefreshMints,
  conf80ReadyMints, prioritizeMomentumRechecks,
  getRawEvent,
  getToken,
  insertCheck,
  persistMarketCheck,
  insertRawEvent,
  insertPolledPage,
  insertTokenIfNew,
  markPipelineRun,
  markWalletPolled,
  countPendingParseRpc,
  dropStaleParseRpc,
  requeueStaleParseRpc,
  recordSourceHolding,
  pendingCountsByType,
  releaseDrainLease,
  releaseJob,
  requeueVersionedParseFailures,
  rescueStuckSeenTokens,
  reviveCandidates,
  sweepStaleJobs,
  tryDrainLease,
  tryWalletLease,
  releaseWalletLease,
  updateRawFromRpc,
  updateToken,
  watchedAddressSet,
  isWatchedAddress,
  type ClaimedJob,
  type TokenPatch,
  type TokenRecord,
} from "@/lib/db/repo";
import {
  performanceAnchor,
  positive,
  resolveGain,
  stampFirstAlert,
  updateAth,
  type FirstAlertFields,
  type GainResult,
} from "@/lib/logic/gains";
import {
  buildConfidence,
  isClearDeadMarket,
  isWeakTick,
  publishReading,
  READING_JUMP,
  reviewCandidate,
  stampCheckpoint,
} from "@/lib/logic/confidence";
import {
  decideArchive,
  decideT0,
  decideT15,
  decideT5,
  isLifeless,
  nextWeakSince,
  shouldRevive,
  type MarketSnapshot,
} from "@/lib/logic/funnel";
import { checkpointObservation, postAnchorQuote, type ObservationStage } from "@/lib/logic/observation-clock";
import { marketReceiptPatch, receiptClock, trueMarketCap, stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
import { planDiscovery } from "@/lib/logic/junk";
import { tradeFollowup } from "@/lib/logic/trade-touch";
import { holdIfSniperOnly, isSniperHeld, onTradeForHeld } from "@/lib/sniper-hold";
import {
  applyExternalTrade,
  coerceWebhookBody,
  isPlainOnly,
  isTradeSide,
  isVersionedTxError,
  normalizeHelius,
  normalizeRpc,
  shouldDiscoverToken,
  type NormalizedEvent,
  type RpcTransaction,
} from "@/lib/logic/parse";
import { hasStoredSocials } from "@/lib/logic/quality";
import { PARSE_RPC_CEILING, POLL_WALLET_BUDGET_MS, SIGS_PER_WALLET, STALE_PARSE_RPC_MINUTES, WALLET_POLL_CONCURRENCY, WALLET_POLL_LIMIT, parseRpcRoom, poolMap, signaturePageSize, planWalletPoll, shouldStartWallet, type PollTier } from "@/lib/logic/poll-guard";
import { CRON_HARD_DEADLINE_MS, RECHECK_WORK_BUDGET_MS, recheckQueueBudgetMs } from "@/lib/logic/cron-deadline";
import { scoreLifeContext, loadScoreContexts } from "@/lib/lifecycle/sync";
import { scoreToken, type ScoreBreakdown } from "@/lib/logic/score";
import { missingMetadata } from "@/lib/logic/metadata";
import { mergeVenue, venueFromPrograms } from "@/lib/logic/venue";
import { PSEUDO_DEX } from "@/lib/market-fallback";
import { MAIN_WALLET } from "@/lib/curve/watch";
import {
  emptySnapshot,
  findExternalTrade,
  getDexSnapshots,
  getJupiterPrices,
  getParsedTransaction,
  getSignatures,
  getTransaction,
  loadMarket,
  loadRug,
  redactSecrets,
  type RugReport,
  RateLimitError,
} from "@/lib/market";

const HOUR = 60 * 60_000;

// The clock travels with the observed price. Never stamp cached or missing prices with job time.
export function observedPricePatch(snap: MarketSnapshot): TokenPatch {
  const raw = snap.priceObservedAt === undefined ? snap.observedAt : snap.priceObservedAt;
  if (!raw || !positive(snap.priceUsd)) return {};
  const priceAt = new Date(raw);
  if (!(priceAt.getTime() > 0 && priceAt.getTime() <= Date.now())) return {};
  return {lastPriceUsd: snap.priceUsd, priceAt};
}

function defined<T extends Record<string, unknown>>(patch: T): TokenPatch {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) next[key] = value;
  }
  return next as TokenPatch;
}

function performanceOf(
  token: TokenRecord,
  snap: MarketSnapshot,
  now: Date,
  anchor: { at: Date; priceUsd: number | null; mcapUsd: number | null },
): {
  gain: GainResult;
  athPriceUsd: number | null;
  athMcapUsd: number | null;
  athGainPct: number | null;
  athAt: Date | null;
} {
  const verified = marketReceiptPatch(snap, token.mint, +now).marketReceipt;
  const quote = verified ? postAnchorQuote({...snap,mcapUsd:trueMarketCap(verified),observedAt:new Date(verified.observedAt).toISOString(),priceObservedAt:verified.fields.price==null?null:new Date(verified.observedAt).toISOString()}, anchor.at, now) : {priceAt:null,mcapAt:null,price:null,mcap:null};
  const price = quote.priceAt && (!token.priceAt || quote.priceAt >= token.priceAt) ? quote.price : null;
  const mcap = quote.mcapAt && (!token.mcapAt || quote.mcapAt >= token.mcapAt) ? quote.mcap : null;
  const gain = resolveGain({lastPrice:price,entryPrice:anchor.priceUsd,lastMcap:mcap,entryMcap:positive(anchor.priceUsd)==null?anchor.mcapUsd:null});
  const kept = gain.gainPct == null ? {gainPct:token.gainPct,basis:token.gainBasis} : gain;
  // Preserve historical peaks, but only admit a new peak on a real post-anchor
  // basis clock. Price and MC can have different source times.
  let ath = {athPriceUsd:token.athPriceUsd, athMcapUsd:token.athMcapUsd, athAt:token.athAt, athGainPct:token.athGainPct};
  if (price != null && quote.priceAt) ath = updateAth({...ath,entryAt:anchor.at,entryPriceUsd:anchor.priceUsd,entryMcapUsd:anchor.mcapUsd,priceUsd:price,mcapUsd:null,observedAt:quote.priceAt});
  if (mcap != null && quote.mcapAt) {
    const prior = ath;
    ath = updateAth({...ath,entryAt:anchor.at,entryPriceUsd:anchor.priceUsd,entryMcapUsd:anchor.mcapUsd,priceUsd:null,mcapUsd:mcap,observedAt:quote.mcapAt});
    if (anchor.priceUsd == null && mcap > (prior.athMcapUsd ?? 0)) ath.athAt = quote.mcapAt;
  }
  return { gain: kept, ...ath };
}

function alertFields(token: TokenRecord, alert: FirstAlertFields | null): FirstAlertFields {
  if (token.firstAlertAt) {
    return {
      firstAlertAt: token.firstAlertAt,
      firstAlertPriceUsd: token.firstAlertPriceUsd,
      firstAlertMcapUsd: token.firstAlertMcapUsd,
    };
  }
  return alert ?? { firstAlertAt: null, firstAlertPriceUsd: null, firstAlertMcapUsd: null };
}

function scoreFrom(
  token: TokenRecord,
  snap: MarketSnapshot,
  rug: RugReport | null,
  now: Date,
  entryAt: Date | null,
  athPrice: number | null,
): ScoreBreakdown {
  const life = scoreLifeContext(token.mint);
  return scoreToken({
    liqUsd: snap.liqUsd,
    volM5: snap.volM5,
    volH1: snap.volH1,
    volH24: snap.volH24,
    buysM5: snap.buysM5,
    sellsM5: snap.sellsM5,
    buysH1: snap.buysH1,
    sellsH1: snap.sellsH1,
    topHolderPct: rug?.topHolderPct ?? token.topHolderPct,
    mintRevoked: rug?.mintRevoked ?? token.mintRevoked,
    freezeRevoked: rug?.freezeRevoked ?? token.freezeRevoked,
    rugcheckNormalised: rug?.normalised ?? token.rugcheckNormalised,
    rugRugged: rug?.rugged,
    lpLockedPct: rug?.lpLockedPct,
    rugInsider: rug?.insiderNetwork,
    entryAt,
    now,
    venue: mergeVenue(token.venue, token.graduated, snap.dexId, snap.migrated).venue,
    graduated: mergeVenue(token.venue, token.graduated, snap.dexId, snap.migrated).graduated,
    lastPriceUsd: positive(snap.priceUsd),
    athPriceUsd: athPrice,
    mcUsd: positive(snap.mcapUsd) ?? token.lastMcapUsd,
    entryMcUsd: token.entryMcapUsd ?? token.firstAlertMcapUsd,
    recentVolM5: life?.recentVolM5,
    locked: life?.locked,
    lifecycleStage: life?.lifecycleStage,
  });
}

const sourceFamily = (src: string | null | undefined): string => (!src || src === "dexscreener" || src === "dex+jupiter" ? "dex" : src);

/** Only a real read gets a source tag. "none" and "unavailable" are not a source. */
function marketSourceOf(snap: MarketSnapshot): string | undefined {
  if (snap.pairCount === 0 && snap.priceUsd == null && snap.mcapUsd == null) return undefined;
  return snap.source && snap.source !== "none" && snap.source !== "unavailable" ? snap.source : undefined;
}

/** True when this reading comes from a different source or exchange than the last one, so the smoother must not hold it back. */
export function marketSwitched(token: Pick<TokenRecord, "marketSource" | "dexId">, snap: MarketSnapshot): boolean {
  const src = marketSourceOf(snap);
  if (src && sourceFamily(token.marketSource) !== sourceFamily(src)) return true;
  const dex = snap.dexId && !PSEUDO_DEX.has(snap.dexId) ? snap.dexId : null;
  return Boolean(token.dexId && dex && token.dexId !== dex);
}

/** A competing writer invalidated a precomputed market reading. Defer current work to
 * a later natural queue tick instead of re-fetching or publishing a stale result. */
class MarketWriteConflict extends Error {constructor(){super("market write deferred: newer token state");this.name="MarketWriteConflict";}}
class MarketEvidenceUnavailable extends Error {constructor(reason="unverified current market receipt"){super(reason);this.name="MarketEvidenceUnavailable";}}
async function updateReading(db:AppDb,mint:string,patch:TokenPatch,token:TokenRecord):Promise<void>{
 if(token.marketReceipt&&patch.marketReceipt===null)throw new MarketEvidenceUnavailable();
 if(!await updateToken(db,mint,patch,token))throw new MarketWriteConflict();
}
function entryIfWatching(token:TokenRecord,patch:TokenPatch){
 if(patch.status!=="watching"||token.entryAt)return;
 const at=token.firstAlertAt??patch.firstAlertAt;if(!at)return;
 patch.entryAt=at;patch.entryPriceUsd=token.firstAlertAt?token.firstAlertPriceUsd:patch.firstAlertPriceUsd??null;
 patch.entryMcapUsd=token.firstAlertAt?token.firstAlertMcapUsd:patch.firstAlertMcapUsd??null;
}
function staleReceipt(token: TokenRecord,snap: MarketSnapshot, now: Date): boolean {
  const incoming=receiptClock(marketReceiptPatch(snap,token.mint,+now).marketReceipt), prior=receiptClock(token.marketReceipt);
  return incoming!=null && prior!=null && incoming<prior;
}

function marketPatch(
  token: TokenRecord,
  snap: MarketSnapshot,
  rug: RugReport | null,
  now: Date,
  options: { keepPerformance: boolean; alert?: FirstAlertFields | null; stage?: ObservationStage },
): TokenPatch {
  const venue = mergeVenue(token.venue, token.graduated, snap.dexId, snap.migrated);
  const switched = marketSwitched(token, snap);
  const receiptPatch = marketReceiptPatch(snap, token.mint, +now);
  const verified = receiptPatch.marketReceipt;
  const anchorQuote=verifiedAnchorQuote(snap,token.mint,now);
  const newAlert=!token.firstAlertAt&&!token.entryAt&&["seen","candidate","watching"].includes(token.status)
    ? reviveFirstAlert(token,anchorQuote,now):null;
  const alert = alertFields(token, options.alert ?? newAlert);
  const anchor = performanceAnchor({
    entryAt: token.entryAt,
    entryPriceUsd: token.entryPriceUsd,
    entryMcapUsd: token.entryMcapUsd,
    ...alert,
  });
  const priced = options.keepPerformance || !anchor ? null : performanceOf(token, snap, now, anchor);
  const entryForScore = token.entryAt ?? alert.firstAlertAt;
  const athPrice = priced?.athPriceUsd ?? token.athPriceUsd;
  const score = scoreFrom(token, snap, rug, now, entryForScore, athPrice);
  let publishedScore = publishReading({
    established: token.scoreBreakdown != null,
    current: token.score,
    pending: token.scorePending,
    next: score.total,
    force: switched,
  });
  const observedPrice = positive(snap.priceUsd);
  const observedMcap = positive(snap.mcapUsd);
  const clock = receiptClock(verified);
  const priorClock = receiptClock(token.marketReceipt);
  const monotone = clock != null && (priorClock == null || clock >= priorClock);
  if (verified && !monotone) throw new MarketEvidenceUnavailable("market observation older than accepted receipt");
  const checkpoint = options.stage ? checkpointObservation({
    stage: options.stage, now, anchorAt:alert.firstAlertAt, anchorPrice:alert.firstAlertPriceUsd,
    anchorMcap:alert.firstAlertMcapUsd, prior:token.checkpointObservations,
    sourceVerified:!!verified&&monotone,
    snap: verified && monotone ? {...snap,mcapUsd:trueMarketCap(verified),observedAt:new Date(verified.observedAt).toISOString(),priceObservedAt:verified.fields.price==null?null:new Date(verified.observedAt).toISOString()} : {...snap,priceUsd:null,mcapUsd:null},
  }) : null;
  // Only a genuinely observed nominal receipt stamps the nominal T15/T60 path.
  // Keep older path marks and late/raw attempts as history, never overwrite them.
  const alertPath = options.stage && options.stage !== "t0" && checkpoint?.receipt.sourceVerified &&
    (options.stage === "t5" || checkpoint.receipt.state === "observed")
    ? stampCheckpoint(token.alertPath, options.stage, checkpoint.gain) : null;
  const confidence = buildConfidence({
    now,
    firstAlertAt: alert.firstAlertAt,
    lastPriceUsd: observedPrice,
    lastMcapUsd: observedMcap,
    firstAlertPriceUsd: alert.firstAlertPriceUsd,
    firstAlertMcapUsd: alert.firstAlertMcapUsd,
    athPriceUsd: athPrice,
    athMcapUsd: priced?.athMcapUsd ?? token.athMcapUsd,
    liqUsd: snap.liqUsd,
    volM5: snap.volM5,
    volH1: snap.volH1,
    t5VolM5: token.t5VolM5,
    topHolderPct: rug?.topHolderPct ?? token.topHolderPct,
    mintRevoked: rug?.mintRevoked ?? token.mintRevoked,
    freezeRevoked: rug?.freezeRevoked ?? token.freezeRevoked,
    rugcheckNormalised: rug?.normalised ?? token.rugcheckNormalised,
    alertPath: alertPath ?? token.alertPath,
    checkpointObservations: checkpoint?.receipts ?? token.checkpointObservations,
  });
  let publishedConfidence = publishReading({
    established: token.confidence != null,
    current: token.confidence ?? confidence.confidence,
    pending: token.confidencePending,
    next: confidence.confidence,
    force: switched,
  });
  // Reusing the same immutable source receipt may not confirm a pending jump.
  const distinct = clock != null && priorClock != null && clock > priorClock;
  if (!distinct && !switched && token.scorePending != null && publishedScore.value !== token.score && Math.abs(score.total-token.score)>READING_JUMP)
    publishedScore={value:token.score,pending:token.scorePending};
  if (!distinct && !switched && token.confidence != null && token.confidencePending != null && publishedConfidence.value !== token.confidence && Math.abs(confidence.confidence-token.confidence)>READING_JUMP)
    publishedConfidence={value:token.confidence,pending:token.confidencePending};
  const commitConfidence = token.confidence == null || publishedConfidence.pending == null;
  const freshAlert = !token.firstAlertAt && alert.firstAlertAt ? alert : null;
  return defined({
    ...missingMetadata(token, snap),
    decimals: token.decimals,
    venue: venue.venue,
    graduated: venue.graduated,
    dexId: snap.dexId && !PSEUDO_DEX.has(snap.dexId) ? snap.dexId : undefined,
    marketSource: marketSourceOf(snap),
    pairCount: snap.pairCount || token.pairCount,
    lastBuyersEstimate: snap.buysM5 ?? token.lastBuyersEstimate,
    lastCheckedAt: now,
    firstSeenQuoteAt: token.firstSeenQuoteAt ?? (token.firstSeenPriceUsd == null && token.firstSeenMcapUsd == null && verified && clock != null && (anchorQuote.priceUsd!=null||anchorQuote.mcapUsd!=null) ? new Date(clock) : undefined),
    firstSeenPriceUsd: token.firstSeenPriceUsd ?? anchorQuote.priceUsd,
    firstSeenMcapUsd: token.firstSeenMcapUsd ?? anchorQuote.mcapUsd,
    // A later market observation is not a transaction execution quote.
    // Preserve historical anchors, but never fabricate a source-wallet buy price.
    weakSince: nextWeakSince(token.weakSince, snap.liqUsd ?? token.lastLiqUsd, snap.volH1 ?? token.lastVolH1, now),
    ...((verified && monotone) ? receiptPatch : {marketReceipt:null,mcapAt:null}),
    ...observedPricePatch(snap),
    lastMcapUsd: snap.mcapUsd,
    lastLiqUsd: snap.liqUsd,
    lastVolM5: snap.volM5,
    lastVolH1: snap.volH1,
    lastVolH24: snap.volH24,
    lastBuysM5: snap.buysM5,
    lastSellsM5: snap.sellsM5,
    lastBuysH1: snap.buysH1,
    lastSellsH1: snap.sellsH1,
    gainPct: priced ? priced.gain.gainPct : undefined,
    gainBasis: priced ? priced.gain.basis : undefined,
    athPriceUsd: priced ? priced.athPriceUsd : undefined,
    athMcapUsd: priced ? priced.athMcapUsd : undefined,
    athGainPct: priced ? priced.athGainPct : undefined,
    athAt: priced ? priced.athAt : undefined,
    score: publishedScore.value,
    scorePending: publishedScore.pending,
    scoreBreakdown:
      token.scoreBreakdown == null || publishedScore.pending == null
        ? { ...score, total: publishedScore.value }
        : token.scoreBreakdown,
    topHolderPct: rug?.topHolderPct ?? token.topHolderPct,
    mintRevoked: rug?.mintRevoked ?? token.mintRevoked,
    freezeRevoked: rug?.freezeRevoked ?? token.freezeRevoked,
    rugcheckNormalised: rug?.normalised ?? token.rugcheckNormalised,
    top10Pct: rug?.top10Pct ?? token.top10Pct,
    rugInsiders: rug?.graphInsiders ?? token.rugInsiders,
    insiderSupplyPct: rug?.insiderSupplyPct ?? token.insiderSupplyPct,
    totalHolders: rug?.totalHolders ?? token.totalHolders,
    rugFullAt: rug?.full ? new Date() : token.rugFullAt,
    lastPriceChangeH1: snap.priceChangeH1 ?? token.lastPriceChangeH1,
    pairCreatedAt: snap.pairCreatedAt ? new Date(snap.pairCreatedAt) : token.pairCreatedAt,
    socials: hasStoredSocials(token.socials) ? undefined : hasStoredSocials(snap.socials) ? snap.socials : undefined,
    firstAlertAt: freshAlert?.firstAlertAt,
    firstAlertPriceUsd: freshAlert?.firstAlertPriceUsd,
    firstAlertMcapUsd: freshAlert?.firstAlertMcapUsd,
    // Watching may have been reached while proof was missing. First genuine later anchor
    // becomes its entry once, atomically in this patch; no historical backfill.
    entryAt: token.status==="watching"&&!token.entryAt&&freshAlert?freshAlert.firstAlertAt:undefined,
    entryPriceUsd: token.status==="watching"&&!token.entryAt&&freshAlert?freshAlert.firstAlertPriceUsd:undefined,
    entryMcapUsd: token.status==="watching"&&!token.entryAt&&freshAlert?freshAlert.firstAlertMcapUsd:undefined,
    confidence: publishedConfidence.value,
    confidencePending: publishedConfidence.pending,
    confidenceReasons: commitConfidence ? confidence.reasons : undefined,
    capRegime: confidence.regime,
    alertPath: alertPath ?? undefined,
    checkpointObservations: checkpoint?.receipts,
  });
}

function skipPerformance(token: TokenRecord, alert: FirstAlertFields | null): boolean {
  return (
    performanceAnchor({
      entryAt: token.entryAt,
      entryPriceUsd: token.entryPriceUsd,
      entryMcapUsd: token.entryMcapUsd,
      ...alertFields(token, alert),
    }) == null
  );
}

function noteCandidate(
  token: TokenRecord,
  snap: MarketSnapshot,
  patch: TokenPatch,
  now: Date,
  allowDemote: boolean,
): { demote: boolean; reason: string | null } {
  if (token.status !== "candidate") return { demote: false, reason: null };
  const weak = isWeakTick({
    liqUsd: snap.liqUsd,
    volH1: snap.volH1,
    buysM5: snap.buysM5,
    buysH1: snap.buysH1,
  });
  const alertPrice = patch.firstAlertPriceUsd ?? token.firstAlertPriceUsd;
  const alertMcap = patch.firstAlertMcapUsd ?? token.firstAlertMcapUsd;
  const review = reviewCandidate({
    weakRechecks: token.weakRechecks,
    weak,
    clearDead: isClearDeadMarket({
      priceUsd: snap.priceUsd,
      mcapUsd: snap.mcapUsd,
      anchorPriceUsd: alertPrice ?? token.firstSeenPriceUsd,
      anchorMcapUsd: alertMcap ?? token.firstSeenMcapUsd,
      buysM5: snap.buysM5,
      sellsM5: snap.sellsM5,
    }),
    lifeless: isLifeless(snap),
    timedArchive: decideArchive({
      status: "candidate",
      now,
      weakSince: patch.weakSince === undefined ? token.weakSince : patch.weakSince,
      liqUsd: snap.liqUsd,
      volH1: snap.volH1,
      entryAt: token.entryAt ?? patch.firstAlertAt ?? token.firstAlertAt,
      gainPct: patch.gainPct === undefined ? token.gainPct : patch.gainPct,
      buysM5: snap.buysM5 ?? token.lastBuysM5,
      sellsM5: snap.sellsM5 ?? token.lastSellsM5,
    }),
    allowDemote,
  });
  patch.weakRechecks = review.weakRechecks;
  return { demote: review.demote, reason: review.reason };
}

async function safeRug(db: AppDb, mint: string): Promise<RugReport | null> {
  try {
    return await loadRug(db, mint);
  } catch (error) {
    console.warn(`[keel] rugcheck skipped for ${mint}`, error instanceof Error ? error.message : error);
    return null;
  }
}

async function followups(db: AppDb, mint: string, jobs: { type: string; delayMs: number; retry?: boolean }[]): Promise<void> {
  const now = Date.now();
  for (const job of jobs) {
    await enqueueJob(db, job.type, { mint, ...(job.retry ? { retry: true } : {}) }, new Date(now + job.delayMs));
  }
}

async function discover(db: AppDb, event: NormalizedEvent, watched: Set<string>, receivedAt: Date): Promise<void> {
  if (!shouldDiscoverToken(event, watched) || !event.mint) return;
  const plan = planDiscovery(event.mint);
  if (plan.action === "ignore") return;
  const seenAt = event.blockTime ?? new Date();
  const isBuy = event.side === "buy";
  const spent = isBuy && event.solDelta != null && event.solDelta < 0 ? Math.abs(event.solDelta) : null;
  if (plan.action === "reject") {
    const created = await insertTokenIfNew(db, {
      mint: event.mint,
      status: "rejected_junk",
      archiveReason: plan.reason,
      score: 0,
      firstSeenAt: seenAt,
      firstSeenReceivedAt: receivedAt,
      sniperBuyTx: isBuy ? event.signature : null,
      sniperBuyAt: isBuy ? seenAt : null,
      sniperBuySol: spent,
      sniperWallet: event.wallet,
      decimals: event.decimals,
      venue: event.venue.venue,
      graduated: event.venue.graduated,
    });
    if (created) {
      await insertCheck(db, {
        mint: event.mint,
        stage: "t0",
        passed: false,
        flags: { reason: plan.reason },
        payload: { signature: event.signature },
      });
    }
    return;
  }
  const created = await insertTokenIfNew(db, {
    mint: event.mint,
    status: "seen",
    score: 50,
    firstSeenAt: seenAt,
    firstSeenReceivedAt: receivedAt,
    sniperBuyTx: isBuy ? event.signature : null,
    sniperBuyAt: isBuy ? seenAt : null,
    sniperBuySol: spent,
    sniperWallet: event.wallet,
    decimals: event.decimals,
    venue: event.venue.venue,
    graduated: event.venue.graduated,
  });
  // Sniper hold lane: a token first pushed by a sniper_source wallet waits, unscored, until promoted.
  if (created) {
    try {
      if (await holdIfSniperOnly(db, event.mint, event.wallet)) return;
    } catch (error) {
      console.warn("[keel] sniper hold check failed", error instanceof Error ? error.message.slice(0, 120) : "error");
    }
  } else {
    try {
      if (await onTradeForHeld(db, event.mint, event.wallet, event.side ?? "")) return;
    } catch (error) {
      console.warn("[keel] sniper hold trade check failed", error instanceof Error ? error.message.slice(0, 120) : "error");
    }
  }
  await queueTradeFollowup(db, event.mint);
}

/** Enqueue enrich_t0 or a deduped trade recheck from a wallet buy/sell. Does not use wallet size or holds. */
export async function queueTradeFollowup(db: AppDb, mint: string): Promise<"enrich_t0" | "recheck_trade" | null> {
  if (await isSniperHeld(db, mint).catch(() => false)) return null;
  const job = tradeFollowup(await getToken(db, mint));
  if (job === "enrich_t0") {
    await enqueueMintJobIfAbsent(db, "enrich_t0", mint);
    return job;
  }
  if (job === "recheck_trade") {
    await enqueueTradeRecheck(db, mint);
    return job;
  }
  return null;
}

export async function ingestHelius(db: AppDb, body: unknown): Promise<{ received: number; stored: number; queued: number }> {
  const watched = await watchedAddressSet(db);
  let stored = 0;
  let queued = 0;
  const txs = coerceWebhookBody(body);
  for (const tx of txs) {
    const event = normalizeHelius(tx, watched);
    if (!event || !watched.has(event.wallet)) continue;
    const needsParse=shouldDiscoverToken(event,watched);
    const fresh = await insertRawEvent(db, event, needsParse ? "parse" : undefined);
    if (!fresh) continue;
    stored += 1;
    if (needsParse) queued += 1;
  }
  return { received: txs.length, stored, queued };
}

async function runParse(db: AppDb, signature: string, diagnostic: ParseRpcDiagnostic): Promise<void> {
  const row = await getRawEvent(db, signature);
  if (!row || row.err || (row.side !== "buy" && row.side !== "sell") || !row.mint) return;
  const watched = new Set<string>(await diagnostic.watched(() => isWatchedAddress(db, row.wallet)) ? [row.wallet] : []);
  const raw=row.rawJson as {rpc?:boolean;keelSourceBalance?:{mint?:string;wallet?:string;amount?:number}}|null;
  const balance=raw?.rpc===true&&raw.keelSourceBalance?.mint===row.mint&&raw.keelSourceBalance?.wallet===row.wallet?raw.keelSourceBalance.amount:null;
  const event: NormalizedEvent = {
    signature: row.signature,
    slot: row.slot,
    blockTime: row.blockTime,
    err: row.err,
    programs: row.programs ?? [],
    source: null,
    wallet: row.wallet,
    mint: row.mint,
    side: row.side === "sell" ? "sell" : "buy",
    solDelta: row.solDelta,
    tokenDelta: row.tokenDelta,
    decimals: null,
    tokenAfter: balance,
    venue: venueFromPrograms(row.programs ?? []),
    raw: row.rawJson,
  };
  await discover(db, event, watched, row.ingestedAt);
  await recordSourceHolding(db,event);
}

function tradeResolved(event: NormalizedEvent | null): boolean {
  return Boolean(event && !event.err && event.mint && isTradeSide(event.side));
}

async function readChainTransaction(db: AppDb, signature: string, diagnostic: ParseRpcDiagnostic): Promise<unknown | null> {
  const endpoint = rpcUrl();
  return diagnostic.read(endpoint,
    (attempt) => getTransaction(db, signature, endpoint, attempt),
    (attempt) => getParsedTransaction(db, signature, endpoint, attempt));
}

/**
 * Fallback when the v1 getTransaction (1 credit) didn't resolve a trade. Helius Enhanced
 * Transactions (100 credits per call) used to run here for every non-trade or failed tx and
 * was the single biggest credit sink; it is gone. Only the free pump.fun / GMGN trade lists
 * are consulted, and only when the RPC already identified the mint.
 */
async function eventFromFallbacks(
  db: AppDb,
  signature: string,
  wallet: string,
  base: NormalizedEvent | null,
): Promise<NormalizedEvent | null> {
  if (!base?.mint || base.err) return null;
  try {
    const trade = await findExternalTrade(db, base.mint, signature, wallet);
    if (!trade) return null;
    return applyExternalTrade(base, trade, wallet, signature);
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    return null;
  }
}

async function runParseRpc(db: AppDb, signature: string, diagnostic: ParseRpcDiagnostic): Promise<void> {
  const row = await getRawEvent(db, signature);
  if (!row) { diagnostic.stats.rawMissing++; return; }
  if (row.mint && row.side !== "unknown" && !row.err) {
    diagnostic.stats.rawAlreadyResolved++;
    if (row.side === "buy" || row.side === "sell") await runParse(db, signature, diagnostic);
    return;
  }
  const tx = await readChainTransaction(db, signature, diagnostic);
  if (tx) diagnostic.stats.rawFetched++;
  let event = tx && typeof tx === "object" ? normalizeRpc(tx as RpcTransaction, row.wallet, signature) : null;
  // A transfer is not a trade, but the free pump.fun / GMGN trade lists are authoritative for a swap this wallet made.
  // A tx with only System / Token / ATA programs cannot swap, so it skips the lookup.
  if (!tradeResolved(event) && !isPlainOnly(event?.programs)) {
    const fallback = await eventFromFallbacks(db, signature, row.wallet, event);
    if (fallback) event = fallback;
  }
  if (!event) {
    diagnostic.stats.unresolved++;
    // The chain returned the transaction but it isn't a token trade for this wallet (e.g. a SOL transfer).
    // Retrying can't change that, and each retry re-ran the 100-credit Enhanced Transactions fallback.
    if (tx) return;
    throw new Error("RPC returned null for transaction");
  }
  if (tradeResolved(event)) diagnostic.stats.normalizedTrade++;
  else diagnostic.stats.normalizedNonTrade++;
  await updateRawFromRpc(db, event);
  const watched = new Set<string>(await diagnostic.watched(() => isWatchedAddress(db, event.wallet)) ? [event.wallet] : []);
  if (!event.err) await discover(db, event, watched, row.ingestedAt);
  await recordSourceHolding(db,event);
}

/**
 * Archived tokens that never passed T0 (e.g. historical imports) have no first-alert anchor, so a revive
 * leaves confidence capped at 80. Give the revive quote as the first alert, but only when it has a real
 * price or MC. Tokens that already have a first alert keep it unchanged.
 */
export function verifiedAnchorQuote(snap:MarketSnapshot,mint:string,now:Date):Pick<MarketSnapshot,"priceUsd"|"mcapUsd"> {
  const r=marketReceiptPatch(snap,mint,+now).marketReceipt;
  return {priceUsd:r?.fields.price??null,mcapUsd:trueMarketCap(r)};
}
export function reviveFirstAlert(
  token: Pick<TokenRecord, "firstAlertAt">,
  snap: Pick<MarketSnapshot, "priceUsd" | "mcapUsd">,
  now: Date,
): FirstAlertFields | null {
  if (token.firstAlertAt) return null;
  if (positive(snap.priceUsd) == null && positive(snap.mcapUsd) == null) return null;
  return stampFirstAlert(
    { firstAlertAt: null, firstAlertPriceUsd: null, firstAlertMcapUsd: null },
    { at: now, priceUsd: snap.priceUsd, mcapUsd: snap.mcapUsd },
  );
}

function firstAlertPatch(alert: FirstAlertFields | null): Partial<TokenPatch> {
  return alert
    ? {
        firstAlertAt: alert.firstAlertAt,
        firstAlertPriceUsd: alert.firstAlertPriceUsd,
        firstAlertMcapUsd: alert.firstAlertMcapUsd,
      }
    : {};
}

async function runT0(db: AppDb, mint: string, retried: boolean): Promise<void> {
  if (await isSniperHeld(db, mint).catch(() => false)) return;
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk" || token.status === "archived") return;
  const snap = await loadMarket(db, mint, true);
  const rug = await safeRug(db, mint);
  const now = new Date();
  const decision = decideT0({ pairCount: snap.pairCount, retried, firstSeenAt: token.firstSeenAt, now });
  if (decision.action === "retry") {
    await followups(db, mint, decision.followups);
    await insertCheck(db, { mint, stage: "t0", passed: false, flags: { pairCount: 0, retry: true }, payload: snap });
    return;
  }
  if (decision.action === "reject") {
    await updateReading(db, mint, { status: "rejected_junk", archiveReason: decision.reason, lastCheckedAt: now, pairCount: 0,marketReceipt:null },token);
    await insertCheck(db, { mint, stage: "t0", passed: false, flags: { reason: decision.reason }, payload: snap });
    return;
  }
  const alert=token.status==="seen"?reviveFirstAlert(token,verifiedAnchorQuote(snap,mint,now),now):null;
  const patch = marketPatch(token, snap, rug, now, {
    keepPerformance: skipPerformance(token, alert),
    alert,
    stage: "t0",
  });
  patch.status = token.status === "seen" ? "candidate" : token.status;
  entryIfWatching(token,patch);
  await updateReading(db,mint,patch,token);
  await followups(db, mint, decision.followups);
  await insertCheck(db, { mint, stage: "t0", passed: true, flags: { pairCount: snap.pairCount, checkpoint: patch.checkpointObservations?.t0 ?? null }, payload: snap });
}

async function runT5(db: AppDb, mint: string, retried: boolean): Promise<void> {
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk" || token.status === "archived") return;
  const snap = await loadMarket(db, mint, true);
  const rug = await safeRug(db, mint);
  const now = new Date();
  const decision = decideT5({ snap, retried, firstSeenAt: token.firstSeenAt, now });
  const patch = marketPatch(token, snap, rug, now, { keepPerformance: skipPerformance(token, null), stage: "t5" });
  if (token.t5VolM5 == null) patch.t5VolM5 = snap.volM5;
  let passed = decision.passed;
  if (decision.action === "archive") {
    patch.status = "archived";
    patch.archiveReason = decision.reason;
    patch.archivedAt = now;
    passed = false;
  } else if (token.status === "candidate") {
    const review = noteCandidate(token, snap, patch, now, false);
    if (review.demote) {
      patch.status = "archived";
      patch.archiveReason = review.reason;
      patch.archivedAt = now;
      passed = false;
    }
  }
  entryIfWatching(token,patch);
  await updateReading(db,mint,patch,token);
  if (decision.action !== "archive" && patch.status !== "archived") await followups(db, mint, decision.followups);
  await insertCheck(db, {
    mint,
    stage: "t5",
    passed,
    flags: decision.flags,
    payload: { snap, score: patch.scoreBreakdown, checkpoint: patch.checkpointObservations?.t5 ?? null },
  });
}

// An independent token-level price cannot fill a pool tuple. Keep its missing
// value explicit; the normal market provider chain already attempts whole-source fallbacks.
async function maybeFillEntryPrice(_db:AppDb,_mint:string,snap:MarketSnapshot):Promise<MarketSnapshot>{return snap;}

async function runT15(db: AppDb, mint: string): Promise<void> {
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk" || token.status === "archived") return;
  let snap = await loadMarket(db, mint, false);
  const rug = await safeRug(db, mint);
  const now = new Date();
  let decision = decideT15({
    liqUsd: snap.liqUsd,
    volH1: snap.volH1,
    volM5: snap.volM5,
    t5VolM5: token.t5VolM5,
    buysM5: snap.buysM5,
    buyersEstimate: snap.buysM5,
    priceUsd: snap.priceUsd,
    mcapUsd: snap.mcapUsd,
    firstSeenPrice: token.firstSeenPriceUsd,
    firstSeenAt: token.firstSeenAt,
    now,
    alreadyWatching: token.status === "watching" || token.entryAt != null,
  });
  if (decision.promote || (decision.needsPrice && decision.hits.length === 1 && token.firstSeenPriceUsd != null && token.status !== "watching" && !token.entryAt)) snap = await maybeFillEntryPrice(db, mint, snap);
  decision = decideT15({
    ...decision,
    liqUsd: snap.liqUsd,
    volH1: snap.volH1,
    volM5: snap.volM5,
    buysM5: snap.buysM5,
    buyersEstimate: snap.buysM5,
    priceUsd: snap.priceUsd,
    mcapUsd: snap.mcapUsd,
    t5VolM5: token.t5VolM5,
    firstSeenPrice: token.firstSeenPriceUsd,
    firstSeenAt: token.firstSeenAt,
    now,
    alreadyWatching: token.status === "watching" || token.entryAt != null,
  });
  const patch = marketPatch(token, snap, rug, now, { keepPerformance: skipPerformance(token, null), stage: "t15" });
  const review = token.status === "candidate" ? noteCandidate(token, snap, patch, now, false) : { demote: false, reason: null };
  let promoted = false;
  if (review.demote) {
    patch.status = "archived";
    patch.archiveReason = review.reason;
    patch.archivedAt = now;
  } else if (decision.promote) {
    patch.status = "watching";
    patch.promotionHits = decision.hits.join(",");
    promoted = true;
  }
  entryIfWatching(token,patch);
  await updateReading(db,mint,patch,token);
  if (patch.status !== "archived") await followups(db, mint, decision.followups);
  await insertCheck(db, {
    mint,
    stage: "t15",
    passed: decision.passed && !review.demote,
    flags: { hits: decision.hits.join(","), needsPrice: decision.needsPrice, promoted, demoted: review.demote },
    payload: { snap, score: patch.scoreBreakdown, checkpoint: patch.checkpointObservations?.t15 ?? null },
  });
}

async function runT60(db: AppDb, mint: string): Promise<void> {
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk" || token.status === "archived") return;
  const snap = await loadMarket(db, mint, false);
  const rug = await safeRug(db, mint);
  const now = new Date();
  const patch = marketPatch(token, snap, rug, now, { keepPerformance: skipPerformance(token, null), stage: "t60" });
  const working = { ...token, ...patch, weakSince: patch.weakSince === undefined ? token.weakSince : patch.weakSince };
  let passed = true;
  let reason: string | null = null;
  if (token.status === "candidate") {
    const review = noteCandidate(token, snap, patch, now, true);
    if (review.demote) {
      patch.status = "archived";
      patch.archiveReason = review.reason;
      patch.archivedAt = now;
      passed = false;
      reason = review.reason;
    } else {
      const decision = decideT15({
        liqUsd: snap.liqUsd,
        volH1: snap.volH1,
        volM5: snap.volM5,
        t5VolM5: token.t5VolM5,
        buysM5: snap.buysM5,
        buyersEstimate: snap.buysM5,
        priceUsd: snap.priceUsd,
        mcapUsd: snap.mcapUsd,
        firstSeenPrice: token.firstSeenPriceUsd,
        firstSeenAt: token.firstSeenAt,
        now,
        alreadyWatching: false,
      });
      if (decision.promote) {
        patch.status = "watching";
        patch.promotionHits = decision.hits.join(",");
        entryIfWatching(token,patch);
        await updateReading(db,mint,patch,token);
        await maybeHold(db, token, now);
        await insertCheck(db, {
          mint,
          stage: "t60",
          passed: true,
          flags: { promoted: true, hits: decision.hits.join(",") },
          payload: { snap, score: patch.scoreBreakdown, checkpoint: patch.checkpointObservations?.t60 ?? null },
        });
        return;
      }
    }
  } else if (isLifeless(snap)) {
    patch.status = "archived";
    patch.archiveReason = "stale_1h";
    patch.archivedAt = now;
    passed = false;
    reason = "stale_1h";
  } else {
    const archive = decideArchive({
      status: token.status,
      now,
      weakSince: working.weakSince ?? null,
      liqUsd: snap.liqUsd,
      volH1: snap.volH1,
      entryAt: token.entryAt,
      gainPct: (patch.gainPct as number | null | undefined) ?? token.gainPct,
      buysM5: snap.buysM5,
      sellsM5: snap.sellsM5,
    });
    if (archive.archive && archive.reason) {
      patch.status = "archived";
      patch.archiveReason = archive.reason;
      patch.archivedAt = now;
      passed = false;
      reason = archive.reason;
    }
  }
  entryIfWatching(token,patch);
  await updateReading(db,mint,patch,token);
  await maybeHold(db, token, now);
  await insertCheck(db, {
    mint,
    stage: "t60",
    passed,
    flags: { reason, lifeless: isLifeless(snap) },
    payload: { snap, score: patch.scoreBreakdown, checkpoint: patch.checkpointObservations?.t60 ?? null },
  });
}

async function maybeHold(_db: AppDb, _token: TokenRecord, _now: Date): Promise<void> {
  // Wallet holds are discovery-only now. Do not schedule hold_check RPC jobs.
}

async function runHold(_db: AppDb, _mint: string): Promise<void> {
  // Leftover hold_check jobs drain as no-ops so they cannot fail the queue or spend Helius credits.
}

async function runTradeRecheck(db: AppDb, mint: string): Promise<void> {
 const token=await getToken(db,mint);
 if(!token||token.status==="rejected_junk")return;
 if(token.status==="seen"){await runT0(db,mint,false);return;}
 const snap=await loadMarket(db,mint,true),now=new Date();
 if(staleReceipt(token,snap,now))throw new MarketEvidenceUnavailable("market observation older than accepted receipt");
 if(token.marketReceipt&&!marketReceiptPatch(snap,mint,+now).marketReceipt)throw new MarketEvidenceUnavailable();
 if(token.status==="archived"){
  if(!shouldRevive(snap.volH1,snap.liqUsd)){
   await updateReading(db,mint,{lastCheckedAt:now,...marketReceiptPatch(snap,mint,+now),...observedPricePatch(snap),lastMcapUsd:snap.mcapUsd,lastLiqUsd:snap.liqUsd,lastVolH1:snap.volH1,lastVolM5:snap.volM5,...missingMetadata(token,snap)},token);return;
  }
  // Same existing RugCheck fetch, but atomically apply the original anchor + status + market reading.
  const rug=await safeRug(db,mint),alert=reviveFirstAlert(token,verifiedAnchorQuote(snap,mint,now),now);
  const patch=marketPatch(token,snap,rug,now,{keepPerformance:skipPerformance(token,alert),alert});
  patch.status="watching";patch.archiveReason=null;patch.reviveCount=token.reviveCount+1;patch.revivedAt=now;entryIfWatching(token,patch);
  if(patch.marketReceipt){
   if(!await persistMarketCheck(db,mint,patch,{mint,stage:"trade_recheck",passed:true,flags:{liqUsd:snap.liqUsd,volH1:snap.volH1,priceUsd:snap.priceUsd},payload:{snap,score:patch.scoreBreakdown,targetAt:null}},
      {priceAt:token.priceAt??null,lastCheckedAt:token.lastCheckedAt,observedAt:snap.observedAt?new Date(snap.observedAt):null,rowRevision:token.rowRevision}))throw new MarketWriteConflict();
  }else{
   // Legacy context may revive visibly, but missing receipt cannot erase canonical state.
   await updateReading(db,mint,patch,token);
   await insertCheck(db,{mint,stage:"trade_recheck",passed:null,flags:{unverifiedMarket:true},payload:{snap}});
  }
  await insertCheck(db,{mint,stage:"revive",passed:true,flags:{volH1:snap.volH1,liqUsd:snap.liqUsd,entryReset:false,trigger:"wallet_trade"},payload:snap});return;
 }
 if(!await applyRefresh(db,mint,snap,"trade_recheck"))throw new MarketWriteConflict();
}

async function dispatch(db: AppDb, job: ClaimedJob, diagnostic: ParseRpcDiagnostic): Promise<void> {
  const mint = typeof job.payload.mint === "string" ? job.payload.mint : "";
  const signature = typeof job.payload.signature === "string" ? job.payload.signature : "";
  const retry = job.payload.retry === true;
  switch (job.type) {
    case "parse":
      await runParse(db, signature, diagnostic);
      return;
    case "parse_rpc":
      await runParseRpc(db, signature, diagnostic);
      return;
    case "enrich_t0":
      await runT0(db, mint, retry);
      return;
    case "recheck_t5":
      await runT5(db, mint, retry);
      return;
    case "recheck_t15":
      await runT15(db, mint);
      return;
    case "recheck_t60":
      await runT60(db, mint);
      return;
    case "recheck_trade":
      await runTradeRecheck(db, mint);
      return;
    case "hold_check":
      await runHold(db, mint);
      return;
    default:
      throw new Error(`Unknown job ${job.type}`);
  }
}

function retryDelay(error: unknown, attempts: number): number | null {
  if (isVersionedTxError(error)) return 5_000;
  if (attempts >= 8) return null;
  if (error instanceof RateLimitError) return error.retryAfterMs;
  const base = Math.min(30 * 60_000, 15_000 * 2 ** Math.max(0, attempts - 1));
  return base + Math.floor(Math.random() * 1000);
}

export type TypeTally = {
  claimed: number;
  done: number;
  released: number;
  failed: number;
  pending: number;
};

export type QueueRun = {
  claimed: number;
  done: number;
  released: number;
  failed: number;
  pending: number;
  heldLease?: boolean;
  byType: Record<string, TypeTally>;
  gains?: { updated: number };
  archive?: { archived: number; revived: number; promoted: number };
};

export const QUEUE_RUN_BUDGET_MS = 80_000;
const CLAIM_HEADROOM_MS = 2_000;
const PARSE_CONCURRENCY = 4;

export function queueBudgetMs(elapsedMs: number, cap = QUEUE_RUN_BUDGET_MS): number {
  return Math.max(0, cap - Math.max(0, elapsedMs));
}

function blankTally(): TypeTally {
  return { claimed: 0, done: 0, released: 0, failed: 0, pending: 0 };
}

async function withPending(db: AppDb, byType: Record<string, TypeTally>): Promise<Record<string, TypeTally>> {
  const pending = await pendingCountsByType(db);
  const next = { ...byType };
  for (const [type, count] of Object.entries(pending)) {
    next[type] = { ...(next[type] ?? blankTally()), pending: count };
  }
  for (const tally of Object.values(next)) {
    if (tally.pending == null) tally.pending = 0;
  }
  return next;
}

async function emptyQueueRun(db: AppDb): Promise<QueueRun> {
  const byType = await withPending(db, {});
  const pending = await countPendingJobs(db);
  return { claimed: 0, done: 0, released: 0, failed: 0, pending, byType };
}

async function runClaimed(
  db: AppDb,
  jobs: ClaimedJob[],
  deadline: number,
  diagnostic: ParseRpcDiagnostic,
): Promise<{ done: number; released: number; failed: number; rpcBlocked: boolean; byType: Record<string, TypeTally> }> {
  const handled = new Set<number>();
  const byType: Record<string, TypeTally> = {};
  const tally = (type: string, field: keyof Omit<TypeTally, "pending">) => {
    const row = byType[type] ?? blankTally();
    row[field] += 1;
    byType[type] = row;
  };
  let cursor = 0;
  let stop = false;
  let rpcBlocked = false;
  let loggedThrottle = false;
  let done = 0;
  let released = 0;
  let failed = 0;

  async function worker(): Promise<void> {
    while (!stop && Date.now() < deadline) {
      const index = cursor;
      cursor += 1;
      if (index >= jobs.length) return;
      const job = jobs[index]!;
      handled.add(job.id);
      tally(job.type, "claimed");
      try {
        await dispatch(db, job, diagnostic);
        await finishJob(db, job.id);
        tally(job.type, "done");
        done += 1;
      } catch (error) {
        if(error instanceof MarketWriteConflict){await deferJob(db,job.id,new Date(Date.now()+240_000));tally(job.type,"released");released++;continue;}
        if(error instanceof MarketEvidenceUnavailable){
          const mint=typeof job.payload.mint==="string"?job.payload.mint:"";
          if(mint)await insertCheck(db,{mint,stage:"market_evidence_unavailable",passed:false,flags:{jobType:job.type,reason:error.message},payload:{snap:emptySnapshot("unavailable")}});
          const delay=retryDelay(error,job.attempts);await failJob(db,job.id,job.attempts,error.message,delay==null?null:new Date(Date.now()+Math.max(delay,240_000)));
          tally(job.type,"failed");failed++;continue;
        }
        if (error instanceof RateLimitError) {
          const retryAt = new Date(Date.now() + Math.max(0, error.retryAfterMs));
          await deferJob(db, job.id, retryAt);
          tally(job.type, "released");
          released += 1;
          if ((error.provider === "rpc" || error.provider === "helius") && error.retryAfterMs >= 2_000) {
            stop = true;
            rpcBlocked = true;
          }
          if (!loggedThrottle) {
            loggedThrottle = true;
            console.warn(`[keel] ${error.provider} throttled (${error.reason}); returned remaining jobs to the queue`);
          }
          continue;
        }
        const message = redactSecrets(error instanceof Error ? error.message : "job failed");
        const delay = retryDelay(error, job.attempts);
        await failJob(db, job.id, job.attempts, message, delay == null ? null : new Date(Date.now() + delay));
        tally(job.type, "failed");
        failed += 1;
        console.warn(`[keel] job ${job.type} failed`, message);
      }
    }
  }

  const workers = Math.min(PARSE_CONCURRENCY, Math.max(1, jobs.length));
  try {
    await Promise.all(Array.from({ length: workers }, () => worker()));
  } finally {
    const deferUntil = stop ? new Date(Date.now() + 15_000) : null;
    for (const job of jobs) {
      if (handled.has(job.id)) continue;
      if (deferUntil) await deferJob(db, job.id, deferUntil);
      else await releaseJob(db, job.id);
      tally(job.type, "released");
      released += 1;
    }
  }
  return { done, released, failed, rpcBlocked, byType };
}

export type QueueTiming = {
  sweepMs: number; versionedMs: number; staleMs: number; orphanMs: number; rescueMs: number;
  claimMs: number; claimCalls: number; dispatchMs: number; flushMs: number; summaryMs: number;
  rpcBlocked: boolean;
  parseRpcMethods?: ParseRpcMethods;
};
export function newQueueTiming(): QueueTiming {
  return { sweepMs: 0, versionedMs: 0, staleMs: 0, orphanMs: 0, rescueMs: 0,
    claimMs: 0, claimCalls: 0, dispatchMs: 0, flushMs: 0, summaryMs: 0, rpcBlocked: false };
}

/** Optional passive timing only: never changes a deadline, a provider call, or admission order. */
async function queueTimed<T>(timing: QueueTiming | undefined, key: Exclude<keyof QueueTiming, "rpcBlocked" | "claimCalls" | "parseRpcMethods">, work: () => Promise<T>): Promise<T> {
  if (!timing) return work();
  const start = Date.now();
  try { return await work(); }
  finally { timing[key] += Math.max(0, Date.now() - start); }
}

export async function processQueue(db: AppDb, limit = 12, budgetMs = 8_000, options?: { types?: readonly string[]; maintenance?: boolean; flush?: boolean; timing?: QueueTiming }): Promise<QueueRun> {
  const diagnostic = new ParseRpcDiagnostic();
  if (options?.timing) options.timing.parseRpcMethods = diagnostic.stats;
  if (budgetMs <= 0 || limit <= 0) return emptyQueueRun(db);
  const queueStartedAt=Date.now();
  const deadline = queueStartedAt + budgetMs;
  let claimed = 0;
  let done = 0;
  let released = 0;
  let failed = 0;
  const byType: Record<string, TypeTally> = {};
  if (options?.maintenance !== false) {
    await queueTimed(options?.timing, "sweepMs", () => sweepStaleJobs(db));
    await queueTimed(options?.timing, "versionedMs", () => requeueVersionedParseFailures(db));
    await queueTimed(options?.timing, "staleMs", () => requeueStaleParseRpc(db, 40));
    await queueTimed(options?.timing, "orphanMs", () => backfillOrphanMints(db, 40));
    await queueTimed(options?.timing, "rescueMs", () => rescueStuckSeenTokens(db, 40));
  }
  // Count only batches that actually admitted RPC work. Urgent jobs retain
  // their priority. Both modes spill into the other age group when underfull.
  let rpcBatches = 0;
  while (Date.now() + CLAIM_HEADROOM_MS < deadline) {
    if (options?.timing) options.timing.claimCalls++;
    const jobs = await queueTimed(options?.timing, "claimMs", () => claimJobs(db, limit, options?.types, prioritizeRpcBacklog(rpcBatches,queueStartedAt)));
    if (jobs.some(job => job.type === "parse_rpc")) rpcBatches++;
    if (jobs.length === 0) break;
    claimed += jobs.length;
    const batch = await queueTimed(options?.timing, "dispatchMs", () => runClaimed(db, jobs, deadline, diagnostic));
    if (options?.flush !== false) await queueTimed(options?.timing, "flushMs", () => flushAlerts(db, deadline));
    done += batch.done;
    released += batch.released;
    failed += batch.failed;
    for (const [type, tally] of Object.entries(batch.byType)) {
      const row = byType[type] ?? blankTally();
      row.claimed += tally.claimed;
      row.done += tally.done;
      row.released += tally.released;
      row.failed += tally.failed;
      byType[type] = row;
    }
    if (batch.rpcBlocked) {
      if (options?.timing) options.timing.rpcBlocked = true;
      break;
    }
  }
  const summary = await queueTimed(options?.timing, "summaryMs", async () => ({
    pending: await countPendingJobs(db), byType: await withPending(db, byType),
  }));
  return { claimed, done, released, failed, ...summary };
}

export async function drainQueue(db: AppDb, startedAt = Date.now()): Promise<QueueRun> {
  const deadline = startedAt + QUEUE_RUN_BUDGET_MS;
  const queue = await processQueue(db, 12, Math.max(0, deadline - Date.now()));
  if (Date.now() + 1_500 < deadline) {
    try {
      queue.gains = await refreshGains(db, { limit: 200, deadline });
      await flushAlerts(db, deadline);
    } catch (error) {
      if (!(error instanceof RateLimitError)) throw error;
      queue.gains = { updated: 0 };
    }
  }
  if (Date.now() + 1_500 < deadline) {
    queue.archive = await runArchiveAndRevive(db, { deadline, dueLimit: 8, reviveLimit: 8 });
  }
  return queue;
}

export type CronRoute = "poll" | "recheck" | "gains" | "archive";

/** Native poll only collects. Dedicated parse drains durable jobs; post-poll work has
 * its own lease and does not hold the wallet lease or consume the gains deadline.
 * Do not race a mutation against a timer and then release its lease while it is still running. */
export async function runCron(db: AppDb, route: CronRoute) {
  const started = Date.now();
  const holder = `${route}:${crypto.randomUUID()}`;
  const walletOnly = route === "poll";
  const claimed = walletOnly ? await tryWalletLease(db, holder) : await tryDrainLease(db, holder);
  if (!claimed) return { route, heldLease: false, skipped: "lease busy" };
  try {
    await markPipelineRun(db, route, "start");
    if (walletOnly) {
      const polled = await pollWallets(db, WALLET_POLL_LIMIT, { deadline: started + POLL_WALLET_BUDGET_MS });
      return { route, heldLease: true, polled };
    }
    if (route === "archive") {
      const archive = await runArchiveAndRevive(db, { deadline: started + 75_000, dueLimit: 40, reviveLimit: 30 });
      return { route, heldLease: true, archive };
    }
    // Price/score context remains unchanged; slow unrelated enrichment is not
    // admitted to this invocation. Parse already has its own durable job lease.
    await loadScoreContexts(db);
    // Full poll runs every five minutes and polls MAIN_WALLET first. Gains/recheck
    // must not contend for the wallet lease or duplicate the same main-wallet poll.
    if (route === "gains") {
      const prices = await refreshGains(db, { limit: 450, deadline: started + 75_000, reserveMs: 12_000 });
      return { route, heldLease: true, prices };
    }
    const prices = await refreshPricesFirst(db, route, started);
    const queue = await runRecheck(db, started);
    return { route, heldLease: true, prices, queue };
  } finally {
    // The platform ceilings are 240s (wallet) and 120s (others); their leases
    // outlive those ceilings. A killed invocation cannot release a successor.
    if (!walletOnly && Date.now() - started >= CRON_HARD_DEADLINE_MS) {
      console.warn(`[keel] ${route} hit ${CRON_HARD_DEADLINE_MS}ms hard deadline; work settled`);
    }
    try { await markPipelineRun(db, route, "finish"); } finally {
      if (walletOnly) await releaseWalletLease(db, holder);
      else await releaseDrainLease(db, holder);
    }
  }
}

async function refreshPricesFirst(db: AppDb, route: CronRoute, started: number): Promise<{ updated: number; ready?: number } | null> {
  if (route === "archive") return null;
  try {
    if (route === "gains") {
      // Whole watch list (Conf80-ready first), ~10 batched Dex calls; leaves the rest of the run for the queue.
      const r = await refreshGains(db, { limit: 450, deadline: started + 40_000, reserveMs: 4_000 });
      return { updated: r.updated };
    }
    // Poll/recheck: Conf80 "ready, waiting for $11K" tokens every tick (one batched Dex call per 30),
    // so the lock fires on the first tick their MC crosses the minimum.
    // Multi Intel tokens (2+ tracked wallets bought) ride the same priority refresh, first.
    const multi = await multiIntelMints(db, 40);
    const mints = await prioritizeMomentumRechecks(db,[...new Set([...multi, ...(await conf80ReadyMints(db))])].slice(0,60));
    if (!mints.length) return { updated: 0, ready: 0 };
    const r = await refreshGains(db, { mints, deadline: Date.now() + 12_000, reserveMs: 4_000 });
    return { updated: r.updated, ready: mints.length };
  } catch (error) {
    console.warn(`[keel] price refresh failed ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
    return { updated: 0 };
  }
}

/**
 * Reserve 15s of the 100s drain deadline for the caller's bookkeeping/follow-up work.
 * The queue's 70s window is measured from the shared start, not from after prices
 * and main-wallet polling. Shadow work only uses the remaining 85s window.
 */
export async function runRecheck(
  db: AppDb,
  startedAt = Date.now(),
): Promise<QueueRun & { aiStored: number; aiSkipped: number; aiAttempted: number }> {
  const deadlineMs = startedAt + RECHECK_WORK_BUDGET_MS;
  const queueBudget = recheckQueueBudgetMs(startedAt);
  const queue = await processQueue(db, 12, queueBudget);
  if (Date.now() >= deadlineMs) return { ...queue, aiStored: 0, aiSkipped: 0, aiAttempted: 0 };
  try {
    const batch = await runShadowVerdictBatch(db, { deadlineMs, limit: 2 });
    return { ...queue, aiStored: batch.stored, aiSkipped: batch.skipped, aiAttempted: batch.attempted };
  } catch (error) {
    const message = error instanceof Error ? error.message : "error";
    console.warn(`[keel] ai verdict batch failed ${message.replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]").slice(0, 160)}`);
    return { ...queue, aiStored: 0, aiSkipped: 0, aiAttempted: 0 };
  }
}

export async function applyRefresh(db: AppDb, mint: string, snap: MarketSnapshot, stage: string, targetAt: Date | null = null): Promise<boolean> {
  const token = await getToken(db, mint);
  if (!token) return false;
  const now = new Date();
  if (staleReceipt(token,snap,now)) return false;
  const rug = ["gain_refresh","delivery_refresh","hourly"].includes(stage) ? null : await safeRug(db, mint);
  const patch = marketPatch(token, snap, rug, now, { keepPerformance: skipPerformance(token, null) });
  if (!token.entryAt && !token.firstAlertAt) {
    delete patch.gainPct;
    delete patch.gainBasis;
    delete patch.athPriceUsd;
    delete patch.athMcapUsd;
    delete patch.athGainPct;
    delete patch.athAt;
  }
  return persistMarketCheck(db, mint, patch, {
    mint,
    stage,
    passed: true,
    flags: { liqUsd: snap.liqUsd, volH1: snap.volH1, priceUsd: snap.priceUsd },
    payload: { snap, score: patch.scoreBreakdown, targetAt },
  }, { priceAt: token.priceAt??null, lastCheckedAt: token.lastCheckedAt, observedAt: snap.observedAt ? new Date(snap.observedAt) : null,rowRevision:token.rowRevision });
}

export async function refreshGains(
  db: AppDb,
  options?: { limit?: number; deadline?: number; mints?: string[]; reserveMs?: number; flush?: boolean },
): Promise<{ updated: number; requested?: number; attempted?: number; deferred?: number; failed?: number; error?: string }> {
  // Reserve time for the provider's inline wait + 8s request timeout and writes.
  const deadline = options?.deadline ?? Date.now() + 30_000;
  const reserve = options?.reserveMs ?? 12_000;
  const canFetch = () => Date.now() + reserve < deadline;
  // Select once: an unsuccessful oldest token must not monopolise this run.
  const mints = options?.mints ?? (await gainRefreshMints(db, options?.limit ?? 200));
  if (!canFetch()) return { updated:0, requested:mints.length,attempted:0,deferred:mints.length,failed:0 };
  let updated = 0, attempted = 0, failed = 0;
  let jupiterAvailable = true;
  for (let index = 0; index < mints.length && canFetch(); index += 30) {
    const batchMints = mints.slice(index, index + 30);
    const snaps = new Map<string, MarketSnapshot>();
    let dexLimited = false;
    let dexError: unknown;
    try {
      const batch = await getDexSnapshots(db, batchMints, { deadline: deadline - 3_000 });
      for (const [mint, snap] of batch) snaps.set(mint, snap);
    } catch (error) {
      dexError = error;
      dexLimited = error instanceof RateLimitError;
      if (!dexLimited && !jupiterAvailable) throw error;
    }
    // Jupiter is supplementary: a failure must not discard good Dex data.
    if (jupiterAvailable && canFetch()) {
      try {
        const fallbackMints = batchMints.filter(mint => positive(snaps.get(mint)?.priceUsd) == null && positive(snaps.get(mint)?.mcapUsd) == null);
        const prices = fallbackMints.length ? await getJupiterPrices(db, fallbackMints, deadline - 3_000) : new Map();
        for (const [mint, price] of prices) {
          const snap = { ...emptySnapshot("jupiter"), baseMint:mint, observedAt:price.observedAt, priceUsd:price.priceUsd, liqUsd:price.liquidity };
          const at=Date.parse(price.observedAt??"");
          if (Number.isFinite(at) && at>0 && at<=Date.now()) snaps.set(mint,stampSnapshotReceipt(snap,mint,"token",at,at));
          else snaps.set(mint,snap);
        }
      } catch {
        jupiterAvailable = false;
      }
    }
    if (snaps.size === 0 && dexError && !dexLimited) throw dexError;
    // Persist each batch before fetching another; don't accumulate a run's writes
    // after its time budget has expired. Provider gates continue to enforce quotas.
    for (const mint of batchMints) {
      if (Date.now() + 1_000 >= deadline) break;
      attempted += 1;
      const snap = snaps.get(mint);
      // An empty response is not a successful market observation.
      if (!snap || (positive(snap.priceUsd) == null && positive(snap.mcapUsd) == null)) {
        failed += 1;
        await insertCheck(db,{mint,stage:"gain_refresh_unavailable",passed:false,flags:{missingQuote:true},payload:{snap:emptySnapshot("unavailable")}});
        continue;
      }
      if (await applyRefresh(db, mint, snap, "gain_refresh")) updated += 1;
      else failed += 1;
    }
    if (options?.flush !== false) await flushAlerts(db, deadline);
    if (dexLimited) break;
  }
  return { updated, requested:mints.length, attempted, deferred:mints.length-attempted, failed };
}

export async function runArchiveAndRevive(
  db: AppDb,
  options?: { deadline?: number; dueLimit?: number; reviveLimit?: number },
): Promise<{ archived: number; revived: number; promoted: number;requested:number;attempted:number;failed:number;deferred:number }> {
  let attempted=0,failed=0;
  // Bounded, evidence-only archive: no extra provider requests or loss of lock history.
  let archived = 0;
  if(options?.deadline==null||Date.now()+5000<options.deadline){
    try{archived=await archiveConfirmedDormant(db,Math.min(options?.dueLimit??8,8));if(archived)console.info("[keel] quiet_archive",archived)}
    catch{console.warn("[keel] quiet_archive failed")}
  }
  let revived = 0;
  let promoted = 0;
  const due = await archiveCandidates(db, options?.dueLimit ?? 40);
  for (const mint of due) {
    if (options?.deadline != null && Date.now() + 5_000 > options.deadline) break;
    attempted+=1;
    const token = await getToken(db, mint);
    if (!token) continue;
    let snap: MarketSnapshot;
    try {
      snap = await loadMarket(db, mint, false, options?.deadline == null ? undefined : options.deadline - 2_000);
    } catch (error) {
      failed+=1;
      if (error instanceof RateLimitError) break;
      continue;
    }
    const now = new Date();
    if (staleReceipt(token,snap,now)) { failed++; continue; }
    const patch = marketPatch(token, snap, null, now, { keepPerformance: skipPerformance(token, null) });
    if (token.status === "candidate") {
      const review = noteCandidate(token, snap, patch, now, true);
      if (review.demote) {
        patch.status = "archived";
        patch.archiveReason = review.reason;
        patch.archivedAt = now;

      } else {
        const decision = decideT15({
          liqUsd: snap.liqUsd,
          volH1: snap.volH1,
          volM5: snap.volM5,
          t5VolM5: token.t5VolM5,
          buysM5: snap.buysM5,
          buyersEstimate: snap.buysM5,
          priceUsd: snap.priceUsd,
          mcapUsd: snap.mcapUsd,
          firstSeenPrice: token.firstSeenPriceUsd,
          firstSeenAt: token.firstSeenAt,
          now,
          alreadyWatching: false,
        });
        if (decision.promote) {
          patch.status = "watching";
          patch.promotionHits = decision.hits.join(",");

        }
      }
    } else {
      const weakSince = patch.weakSince === undefined ? token.weakSince : patch.weakSince;
      const gainPct = (patch.gainPct as number | null | undefined) ?? token.gainPct;
      const lifeless =
        token.firstSeenAt != null &&
        now.getTime() - token.firstSeenAt.getTime() >= HOUR &&
        isLifeless(snap);
      const archive = decideArchive({
        status: token.status,
        now,
        weakSince: weakSince ?? null,
        liqUsd: snap.liqUsd,
        volH1: snap.volH1,
        entryAt: token.entryAt,
        gainPct,
        buysM5: snap.buysM5,
        sellsM5: snap.sellsM5,
      });
      if (lifeless || archive.archive) {
        patch.status = "archived";
        patch.archiveReason = lifeless ? "stale_1h" : archive.reason;
        patch.archivedAt = now;

      }
    }
    entryIfWatching(token,patch);
    if(!await updateToken(db,mint,patch,token)){failed++;continue;}
    if(patch.status==="archived"&&token.status!=="archived")archived++;
    if(patch.status==="watching"&&token.status!=="watching")promoted++;
  }

  const archivedMints = await reviveCandidates(db, options?.reviveLimit ?? 30);
  for (const mint of archivedMints) {
    if (options?.deadline != null && Date.now() + 5_000 > options.deadline) break;
    attempted+=1;
    const token = await getToken(db, mint);
    if (!token || token.status !== "archived") continue;
    let snap: MarketSnapshot;
    try {
      snap = await loadMarket(db, mint, false, options?.deadline == null ? undefined : options.deadline - 2_000);
    } catch (error) {
      failed+=1;
      if (error instanceof RateLimitError) break;
      continue;
    }
    if (staleReceipt(token,snap,new Date())) {failed++;continue;}
    if (!shouldRevive(snap.volH1, snap.liqUsd)) {
      if(!await updateToken(db, mint, {
        lastCheckedAt: new Date(),
        lastLiqUsd: snap.liqUsd,
        lastVolH1: snap.volH1,
        ...marketReceiptPatch(snap,mint,Date.now()),
        lastMcapUsd:snap.mcapUsd,
        ...observedPricePatch(snap),
        ...missingMetadata(token, snap),
      },token))failed++;
      continue;
    }
    const now = new Date();
    const revivePatch:TokenPatch={
      status: "watching",
      archiveReason: null,
      reviveCount: token.reviveCount + 1,
      revivedAt: now,
      lastCheckedAt: now,
      ...marketReceiptPatch(snap, mint, +now),
      ...observedPricePatch(snap),
      lastMcapUsd: snap.mcapUsd,
      lastLiqUsd: snap.liqUsd,
      lastVolH1: snap.volH1,
      lastVolM5: snap.volM5,
      ...missingMetadata(token, snap),
      ...firstAlertPatch(reviveFirstAlert(token, verifiedAnchorQuote(snap,mint,now), now)),
    };
    entryIfWatching(token,revivePatch);
    if(!await updateToken(db,mint,revivePatch,token)){failed++;continue;}
    await insertCheck(db, {
      mint,
      stage: "revive",
      passed: true,
      flags: { volH1: snap.volH1, liqUsd: snap.liqUsd, entryReset: false },
      payload: snap,
    });
    revived += 1;
  }
  // Preserve historical rows per owner instruction. Retention is a separate decision.
  return { archived, revived, promoted,requested:due.length+archivedMints.length,attempted,failed,deferred:due.length+archivedMints.length-attempted };
}

export async function archiveToken(db: AppDb, mint: string): Promise<TokenRecord | null> {
  const token = await getToken(db, mint);
  if (!token) return null;
  if (token.status === "rejected_junk") return token;
  const now = new Date();
  if(!await updateToken(db,mint,{status:"archived",archiveReason:"manual",archivedAt:now},token))return getToken(db,mint);
  await insertCheck(db, { mint, stage: "archive", passed: true, flags: { reason: "manual" }, payload: null });
  return getToken(db, mint);
}

export async function reviveToken(db: AppDb, mint: string): Promise<TokenRecord | null> {
  const token = await getToken(db, mint);
  if (!token || token.status !== "archived") return token;
  let snap = emptySnapshot();
  try {
    snap = await loadMarket(db, mint, false);
  } catch (error) {
    if (!(error instanceof RateLimitError)) console.warn("[keel] revive market fetch failed", error);
  }
  const now = new Date();
  const reviveSnap = snap.pairCount > 0 ? snap : { ...snap, marketReceipt: undefined, priceObservedAt: null, priceUsd: token.lastPriceUsd, mcapUsd: token.lastMcapUsd, liqUsd: token.lastLiqUsd, volH1: token.lastVolH1, volM5: token.lastVolM5, buysM5: token.lastBuysM5, sellsM5: token.lastSellsM5, buysH1: token.lastBuysH1, sellsH1: token.lastSellsH1 };
  const alert = reviveFirstAlert(token, verifiedAnchorQuote(reviveSnap,mint,now), now);
  const patch = marketPatch(token, reviveSnap, null, now, {
    keepPerformance: skipPerformance(token, alert),
    alert,
  });
  patch.status = "watching";
  patch.reviveCount = token.reviveCount + 1;
  patch.revivedAt = now;
  if (!token.entryAt && !token.firstAlertAt && !alert) {
    delete patch.gainPct;
    delete patch.gainBasis;
    delete patch.athPriceUsd;
    delete patch.athMcapUsd;
    delete patch.athGainPct;
    delete patch.athAt;
  }
  entryIfWatching(token,patch);
  // User manual status change does not rewrite existing canonical data during outage.
  const manualPatch=token.marketReceipt&&!patch.marketReceipt?{status:"watching",reviveCount:token.reviveCount+1,revivedAt:now}:patch;
  if(!await updateToken(db,mint,manualPatch,token))return getToken(db,mint);
  await insertCheck(db, {
    mint,
    stage: "revive",
    passed: true,
    flags: { manual: true, entryReset: false },
    payload: { entryAt: token.entryAt },
  });
  return getToken(db, mint);
}

const SIGNATURE_PAGE = SIGS_PER_WALLET;

type SignatureRow = { signature: string; slot?: number; blockTime?: number | null; err?: unknown };

async function walkSignatures(
  db: AppDb,
  address: string,
  until: string | null,
  before: string | null,
  tier: PollTier | undefined,
  deadline?: number,
): Promise<{ rows: SignatureRow[]; exhausted: boolean; newest: string | null; blocked: boolean; attempted: boolean; malformed: boolean }> {
  if (deadline != null && Date.now() + 2_000 > deadline) {
    return { rows: [], exhausted: false, newest: null, blocked: false, attempted: false, malformed:false };
  }
  let batch: SignatureRow[];
  try {
    batch = await getSignatures(db, address, until, before, signaturePageSize(until,tier));
  } catch (error) {
    if (error instanceof RateLimitError) return { rows: [], exhausted: false, newest: null, blocked: true, attempted: true, malformed:false };
    throw error;
  }
  const rows=Array.isArray(batch)?batch.filter(row=>row&&typeof row.signature==="string"&&Boolean(row.signature)):[];
  const malformed=!Array.isArray(batch)||rows.length!==batch.length||new Set(rows.map(r=>r.signature)).size!==rows.length||rows.some(r=>r.signature===before||r.signature===until);
  const newest = malformed ? null : (rows[0]?.signature ?? null);
  return { rows, exhausted: !malformed && batch.length < signaturePageSize(until,tier), newest, blocked: false, attempted: true, malformed };
}

async function storePolledSignatures(db:AppDb,wallet:string,rows:SignatureRow[],_room:number):Promise<{signatures:number;queued:number}> {
  return insertPolledPage(db,wallet,rows);
}

export async function pollWallets(
  db: AppDb,
  walletLimit = WALLET_POLL_LIMIT,
  options?: { deadline?: number; concurrency?: number; only?: string[] },
) {
  const deadline = options?.deadline ?? Date.now() + POLL_WALLET_BUDGET_MS;
  const concurrency = Math.max(1, options?.concurrency ?? WALLET_POLL_CONCURRENCY);
  await dropStaleParseRpc(db, STALE_PARSE_RPC_MINUTES);
  let rows = await enabledWallets(db, walletLimit, options?.only);
  if (!options?.only) {
    // Main wallet is polled first on every run as the fallback to the Helius webhook; raw_events dedupes by signature.
    const main = rows.find((w) => w.address === MAIN_WALLET) ?? (await enabledWallets(db, 1, [MAIN_WALLET]))[0];
    if (main) rows = [main, ...rows.filter((w) => w.address !== MAIN_WALLET)];
  }
  let signatures = 0;
  let queued = 0;
  let throttled = 0;
  let skipped = 0;
  // Report partial pages and provider failures separately from durable completion.
  let attempted=0, completed=0, timedOut=0, late=0, rateLimited=0, blockedBeforeStart=0, discarded=0;
  let pending = await countPendingParseRpc(db);
  let blocked = false;
  const pollFailures: { address: string; message: string }[] = [];
  let gate = Promise.resolve();
  const locked = async <T,>(fn: () => Promise<T>): Promise<T> => {
    let release: () => void = () => {};
    const next = new Promise<void>((resolve) => { release = resolve; });
    const wait = gate;
    gate = next;
    await wait;
    try {
      return await fn();
    } finally {
      release();
    }
  };
  await poolMap(rows, concurrency, async (wallet) => {
    if (blocked || !shouldStartWallet(Date.now(), deadline)) {
      skipped += 1;
      if (blocked) blockedBeforeStart += 1; else timedOut += 1;
      return;
    }
    attempted += 1;
    try {
      const until = wallet.last_signature;
      const pendingHead=wallet.poll_head_signature??null;
      const before=pendingHead?wallet.resume_before:null;
      const tip = await walkSignatures(db, wallet.address, until, before, wallet.poll_tier, deadline);
      if (!tip.attempted) { attempted -= 1; timedOut += 1; }
      if (tip.blocked) {
        rateLimited += 1;
        await locked(async () => {
          await markWalletPolled(db, wallet.address, null, wallet.resume_before);
          blocked = true;
          skipped += 1;
        });
        return;
      }
      await locked(async () => {
        // A concurrent rate limit stops new requests, not persistence of already acquired pages.
        if (!tip.attempted) return;
        const room = parseRpcRoom(pending, PARSE_RPC_CEILING);
        const stored = await storePolledSignatures(db, wallet.address, tip.rows, Math.max(0, room));
        signatures += stored.signatures;
        queued += stored.queued;
        pending += stored.queued;
        if(tip.malformed){
          // Retain valid acquired rows but never certify/advance a malformed page.
          await markWalletPolled(db,wallet.address,null,wallet.resume_before);
          pollFailures.push({address:wallet.address,message:"poll returned malformed signature row; cursor retained"});
          return;
        }
        const checkpoint = planWalletPoll({
          previousCursor: until,
          newest: tip.newest,
          pendingHead,
          oldest: tip.rows.at(-1)?.signature??null,
          fetched: tip.rows.length,
          cap: signaturePageSize(until,wallet.poll_tier),
          exhausted: tip.exhausted,
        });
        const burst = checkpoint.throttled;
        await markWalletPolled(db, wallet.address, checkpoint.lastSignature, checkpoint.resumeBefore, burst, checkpoint.resumeHead);
        if (burst) throttled += 1;
        if (tip.attempted) { completed += 1; if (Date.now() >= deadline) late += 1; }
      });
    } catch (error) {
      await locked(async () => {
        await markWalletPolled(db, wallet.address, null, wallet.resume_before);
        if (error instanceof RateLimitError) { blocked = true; rateLimited += 1; }
      });
      if (!(error instanceof RateLimitError)) {
        pollFailures.push({
          address: wallet.address,
          message: redactSecrets(error instanceof Error ? error.message : "poll failed"),
        });
      }
    }
  });
  if (pollFailures.length > 0) {
    console.warn(summarizePollFailures(pollFailures, rows.length));
  }
  const failed=pollFailures.length;
  const partial=rows.length===0 || completed!==rows.length || failed>0 || timedOut>0 || late>0 || throttled>0 || blocked;
  return { wallets: rows.length, signatures, queued, throttled, skipped, blocked,
    attempted,completed,failed,timedOut,late,rateLimited,blockedBeforeStart,discarded,partial };
}

/** Collapse per-wallet poll errors into one summary warning per run. */
export function summarizePollFailures(
  failures: readonly { address: string; message: string }[],
  totalWallets: number,
): string {
  const buckets = new Map<string, { count: number; wallets: string[] }>();
  for (const f of failures) {
    const key = f.message.replace(/\b[1-9A-HJ-NP-Za-km-z]{64,90}\b/g, "<sig>").slice(0, 140);
    const entry = buckets.get(key) ?? { count: 0, wallets: [] };
    entry.count += 1;
    if (entry.wallets.length < 3) entry.wallets.push(f.address);
    buckets.set(key, entry);
  }
  const top = [...buckets.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 3)
    .map(([msg, info]) => `${info.count}x "${msg}" (e.g. ${info.wallets.join(", ")})`)
    .join("; ");
  return `[keel] poll summary: ${failures.length}/${totalWallets} wallets failed; ${top}`;
}
