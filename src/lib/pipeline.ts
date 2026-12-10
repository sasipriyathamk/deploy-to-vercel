import { flushAlerts } from "@/lib/alerts/telegram";
import { flushNtfyAlerts } from "@/lib/alerts/ntfy";
import { multiIntelMints, runMultiIntelStep } from "@/lib/multi-intel";
import { runAPlusStep } from "@/lib/alerts/a-plus";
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
  GAINS_BOOK_LIMIT,
  applySlowLaneQuotes,
  isSlowLaneMcap,
  mcapStillSlow,
  SLOW_LANE_FULL_CONF,
  stampSlowLaneMisses,
  tokenRefreshLanes,
  conf80ReadyMints,
  excludeMajors,
  hotLaneMints,
  getRawEvent,
  getToken,
  insertCheck,
  persistMarketCheck,
  insertRawEvent,
  insertTokenIfNew,
  markPipelineRun,
  markWalletPolled,
  countPendingParseRpc,
  dropStaleParseRpc,
  requeueStaleParseRpc,
  pendingCountsByType,
  pruneStorage,
  releaseDrainLease,
  releaseJob,
  requeueVersionedParseFailures,
  rescueStuckSeenTokens,
  reviveCandidates,
  copyFirstAlertToEntry,
  sweepStaleJobs,
  tryDrainLease,
  tryWalletLease,
  releaseWalletLease,
  updateRawFromRpc,
  updateToken,
  watchedAddressSet,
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
import { settleQuote } from "@/lib/logic/quote-tick";
import {
  buildConfidence,
  isClearDeadMarket,
  isWeakTick,
  publishReading,
  reviewCandidate,
  stampCheckpoint,
  type CheckpointStage,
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
import { planDiscovery } from "@/lib/logic/junk";
import { isMajor } from "@/lib/logic/majors";
import { tradeFollowup } from "@/lib/logic/trade-touch";
import { runConf80Step } from "@/lib/conf80/book";
import { runGmgnStep, runGmgnWatch } from "@/lib/gmgn/step";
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
import { PARSE_RPC_CEILING, POLL_WALLET_BUDGET_MS, SIGS_PER_WALLET, STALE_PARSE_RPC_MINUTES, WALLET_POLL_CONCURRENCY, WALLET_POLL_LIMIT, parseRpcRoom, poolMap, signaturePageSize, planWalletPoll, shouldStartWallet } from "@/lib/logic/poll-guard";
import { CRON_HARD_DEADLINE_MS, withCronDeadline } from "@/lib/logic/cron-deadline";
import { newSignatures } from "@/lib/logic/dedupe";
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

/** Last price/mcap written to the token. An unconfirmed jump stays in quote_hold_* instead. */
function quoteFields(token: TokenRecord, snap: MarketSnapshot): Pick<TokenPatch, "lastPriceUsd" | "lastMcapUsd" | "quoteHoldPriceUsd" | "quoteHoldMcapUsd" | "quoteHoldAt"> {
  if (positive(snap.priceUsd) == null && positive(snap.mcapUsd) == null) {
    return { lastPriceUsd: snap.priceUsd, lastMcapUsd: snap.mcapUsd };
  }
  const nextAt = snap.observedAt ? Date.parse(snap.observedAt) : null;
  const settled = settleQuote({
    price: token.lastPriceUsd,
    mcap: token.lastMcapUsd,
    holdPrice: token.quoteHoldPriceUsd,
    holdMcap: token.quoteHoldMcapUsd,
    holdAt: token.quoteHoldAt?.getTime() ?? null,
    nextPrice: snap.priceUsd,
    nextMcap: snap.mcapUsd,
    nextAt: nextAt != null && Number.isFinite(nextAt) ? nextAt : null,
    liqUsd: snap.liqUsd,
  });
  return {
    lastPriceUsd: settled.price,
    lastMcapUsd: settled.mcap,
    quoteHoldPriceUsd: settled.holdPrice,
    quoteHoldMcapUsd: settled.holdMcap,
    quoteHoldAt: settled.holdAt != null ? new Date(settled.holdAt) : null,
  };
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
  const price = positive(snap.priceUsd);
  const mcap = positive(snap.mcapUsd);
  const gain = resolveGain({
    lastPrice: price,
    entryPrice: anchor.priceUsd,
    lastMcap: mcap,
    entryMcap: anchor.mcapUsd,
  });
  const kept =
    gain.gainPct == null && token.gainPct != null
      ? { gainPct: token.gainPct, basis: token.gainBasis }
      : gain;
  const ath = updateAth({
    entryAt: anchor.at,
    entryPriceUsd: anchor.priceUsd,
    entryMcapUsd: anchor.mcapUsd,
    athPriceUsd: token.athPriceUsd,
    athMcapUsd: token.athMcapUsd,
    athAt: token.athAt,
    priceUsd: price,
    mcapUsd: mcap,
    observedAt: now,
  });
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

function marketPatch(
  token: TokenRecord,
  snap: MarketSnapshot,
  rug: RugReport | null,
  now: Date,
  options: { keepPerformance: boolean; alert?: FirstAlertFields | null; stage?: CheckpointStage },
): TokenPatch {
  const venue = mergeVenue(token.venue, token.graduated, snap.dexId, snap.migrated);
  const switched = marketSwitched(token, snap);
  const alert = alertFields(token, options.alert ?? null);
  const anchor = performanceAnchor({
    entryAt: token.entryAt,
    entryPriceUsd: token.entryPriceUsd,
    entryMcapUsd: token.entryMcapUsd,
    ...alert,
  });
  const published = quoteFields(token, snap);
  const perfSnap: MarketSnapshot = { ...snap, priceUsd: published.lastPriceUsd ?? null, mcapUsd: published.lastMcapUsd ?? null };
  const priced = options.keepPerformance || !anchor ? null : performanceOf(token, perfSnap, now, anchor);
  const entryForScore = token.entryAt ?? alert.firstAlertAt;
  const athPrice = priced?.athPriceUsd ?? token.athPriceUsd;
  const score = scoreFrom(token, perfSnap, rug, now, entryForScore, athPrice);
  const publishedScore = publishReading({
    established: token.scoreBreakdown != null,
    current: token.score,
    pending: token.scorePending,
    next: score.total,
    force: switched,
  });
  const observedPrice = positive(published.lastPriceUsd);
  const observedMcap = positive(published.lastMcapUsd);
  const sinceAlertGain = resolveGain({
    lastPrice: observedPrice,
    entryPrice: alert.firstAlertPriceUsd,
    lastMcap: observedMcap,
    entryMcap: alert.firstAlertMcapUsd,
  }).gainPct;
  const alertPath = options.stage ? stampCheckpoint(token.alertPath, options.stage, sinceAlertGain) : null;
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
  });
  const publishedConfidence = publishReading({
    established: token.confidence != null,
    current: token.confidence ?? confidence.confidence,
    pending: token.confidencePending,
    next: confidence.confidence,
    force: switched,
  });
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
    firstSeenPriceUsd: token.firstSeenPriceUsd ?? positive(snap.priceUsd),
    firstSeenMcapUsd: token.firstSeenMcapUsd ?? positive(snap.mcapUsd),
    sniperBuyPriceUsd: token.sniperBuyPriceUsd ?? positive(snap.priceUsd),
    sniperBuyMcapUsd: token.sniperBuyMcapUsd ?? positive(snap.mcapUsd),
    weakSince: nextWeakSince(token.weakSince, snap.liqUsd ?? token.lastLiqUsd, snap.volH1 ?? token.lastVolH1, now),
    lastPriceUsd: published.lastPriceUsd,
    lastMcapUsd: published.lastMcapUsd,
    quoteHoldPriceUsd: published.quoteHoldPriceUsd,
    quoteHoldMcapUsd: published.quoteHoldMcapUsd,
    quoteHoldAt: published.quoteHoldAt,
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
    confidence: publishedConfidence.value,
    confidencePending: publishedConfidence.pending,
    confidenceReasons: commitConfidence ? confidence.reasons : undefined,
    capRegime: confidence.regime,
    alertPath: alertPath ?? undefined,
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

async function discover(db: AppDb, event: NormalizedEvent, watched: Set<string>): Promise<void> {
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
  await insertTokenIfNew(db, {
    mint: event.mint,
    status: "seen",
    score: 50,
    firstSeenAt: seenAt,
    sniperBuyTx: isBuy ? event.signature : null,
    sniperBuyAt: isBuy ? seenAt : null,
    sniperBuySol: spent,
    sniperWallet: event.wallet,
    decimals: event.decimals,
    venue: event.venue.venue,
    graduated: event.venue.graduated,
  });
  await queueTradeFollowup(db, event.mint);
}

/** Enqueue enrich_t0 or a deduped trade recheck from a wallet buy/sell. Does not use wallet size or holds. */
export async function queueTradeFollowup(db: AppDb, mint: string): Promise<"enrich_t0" | "recheck_trade" | null> {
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
    if (!event) continue;
    const fresh = await insertRawEvent(db, event);
    if (!fresh) continue;
    stored += 1;
    if (shouldDiscoverToken(event, watched)) {
      await enqueueJob(db, "parse", { signature: event.signature }, new Date());
      queued += 1;
    }
  }
  return { received: txs.length, stored, queued };
}

async function runParse(db: AppDb, signature: string): Promise<void> {
  const row = await getRawEvent(db, signature);
  if (!row || row.err || (row.side !== "buy" && row.side !== "sell") || !row.mint) return;
  const watched = await watchedAddressSet(db);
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
    venue: venueFromPrograms(row.programs ?? []),
    raw: row.rawJson,
  };
  await discover(db, event, watched);
}

function tradeResolved(event: NormalizedEvent | null): boolean {
  return Boolean(event && !event.err && event.mint && isTradeSide(event.side));
}

async function readChainTransaction(db: AppDb, signature: string): Promise<unknown | null> {
  try {
    const tx = await getTransaction(db, signature);
    if (tx) return tx;
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    if (!isVersionedTxError(error)) {
      // The parsed method is the second chance for a null or a versioned payload.
    }
  }
  try {
    return await getParsedTransaction(db, signature);
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    return null;
  }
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

async function runParseRpc(db: AppDb, signature: string): Promise<void> {
  const row = await getRawEvent(db, signature);
  if (!row) return;
  if (row.mint && row.side !== "unknown" && !row.err) {
    if (row.side === "buy" || row.side === "sell") await runParse(db, signature);
    return;
  }
  const tx = await readChainTransaction(db, signature);
  let event = tx && typeof tx === "object" ? normalizeRpc(tx as RpcTransaction, row.wallet, signature) : null;
  // A transfer is not a trade, but the free pump.fun / GMGN trade lists are authoritative for a swap this wallet made.
  // A tx with only System / Token / ATA programs cannot swap, so it skips the lookup.
  if (!tradeResolved(event) && !isPlainOnly(event?.programs)) {
    const fallback = await eventFromFallbacks(db, signature, row.wallet, event);
    if (fallback) event = fallback;
  }
  if (!event) {
    // The chain returned the transaction but it isn't a token trade for this wallet (e.g. a SOL transfer).
    // Retrying can't change that, and each retry re-ran the 100-credit Enhanced Transactions fallback.
    if (tx) return;
    throw new Error("RPC returned null for transaction");
  }
  await updateRawFromRpc(db, event);
  const watched = await watchedAddressSet(db);
  if (!event.err) await discover(db, event, watched);
  if (event.mint && event.tokenAfter != null && !event.err && isTradeSide(event.side)) {
    await updateToken(db, event.mint, { sniperStillHolding: event.tokenAfter > 0 });
  }
}

async function runT0(db: AppDb, mint: string, retried: boolean): Promise<void> {
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk" || token.status === "archived") return;
  const snap = await loadMarket(db, mint, true);
  if (isMajor(mint, snap.name ?? token.name, snap.symbol ?? token.symbol)) {
    // Wrapped / stable / LST / tokenized stock / protocol token: not a memecoin, stop tracking (row kept).
    await updateToken(db, mint, { status: "rejected_junk", archiveReason: "major", lastCheckedAt: new Date() });
    await insertCheck(db, { mint, stage: "t0", passed: false, flags: { reason: "major" }, payload: snap });
    return;
  }
  const rug = await safeRug(db, mint);
  const now = new Date();
  const decision = decideT0({ pairCount: snap.pairCount, retried, firstSeenAt: token.firstSeenAt, now });
  if (decision.action === "retry") {
    await followups(db, mint, decision.followups);
    await insertCheck(db, { mint, stage: "t0", passed: false, flags: { pairCount: 0, retry: true }, payload: snap });
    return;
  }
  if (decision.action === "reject") {
    await updateToken(db, mint, { status: "rejected_junk", archiveReason: decision.reason, lastCheckedAt: now, pairCount: 0 });
    await insertCheck(db, { mint, stage: "t0", passed: false, flags: { reason: decision.reason }, payload: snap });
    return;
  }
  const alert =
    token.status === "seen"
      ? stampFirstAlert(
          {
            firstAlertAt: token.firstAlertAt,
            firstAlertPriceUsd: token.firstAlertPriceUsd,
            firstAlertMcapUsd: token.firstAlertMcapUsd,
          },
          { at: now, priceUsd: snap.priceUsd, mcapUsd: snap.mcapUsd },
        )
      : null;
  const patch = marketPatch(token, snap, rug, now, {
    keepPerformance: skipPerformance(token, alert),
    alert,
  });
  patch.status = token.status === "seen" ? "candidate" : token.status;
  await updateToken(db, mint, patch);
  await followups(db, mint, decision.followups);
  await insertCheck(db, { mint, stage: "t0", passed: true, flags: { pairCount: snap.pairCount }, payload: snap });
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
  await updateToken(db, mint, patch);
  if (decision.action !== "archive" && patch.status !== "archived") await followups(db, mint, decision.followups);
  await insertCheck(db, {
    mint,
    stage: "t5",
    passed,
    flags: decision.flags,
    payload: { snap, score: patch.scoreBreakdown },
  });
}

async function maybeFillEntryPrice(db: AppDb, mint: string, snap: MarketSnapshot): Promise<MarketSnapshot> {
  if (positive(snap.priceUsd)) return snap;
  try {
    const prices = await getJupiterPrices(db, [mint]);
    const price = prices.get(mint);
    if (!price) return snap;
    return { ...snap, priceUsd: price.priceUsd, liqUsd: snap.liqUsd ?? price.liquidity };
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    return snap;
  }
}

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
  if (decision.promote) snap = await maybeFillEntryPrice(db, mint, snap);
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
  await updateToken(db, mint, patch);
  if (promoted && !token.entryAt) await copyFirstAlertToEntry(db, mint);
  if (patch.status !== "archived") await followups(db, mint, decision.followups);
  await insertCheck(db, {
    mint,
    stage: "t15",
    passed: decision.passed && !review.demote,
    flags: { hits: decision.hits.join(","), promoted, demoted: review.demote },
    payload: { snap, score: patch.scoreBreakdown },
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
        await updateToken(db, mint, patch);
        if (!token.entryAt) await copyFirstAlertToEntry(db, mint);
        await maybeHold(db, token, now);
        await insertCheck(db, {
          mint,
          stage: "t60",
          passed: true,
          flags: { promoted: true, hits: decision.hits.join(",") },
          payload: { snap, score: patch.scoreBreakdown },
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
  await updateToken(db, mint, patch);
  await maybeHold(db, token, now);
  await insertCheck(db, {
    mint,
    stage: "t60",
    passed,
    flags: { reason, lifeless: isLifeless(snap) },
    payload: { snap, score: patch.scoreBreakdown },
  });
}

async function maybeHold(_db: AppDb, _token: TokenRecord, _now: Date): Promise<void> {
  // Wallet holds are discovery-only now. Do not schedule hold_check RPC jobs.
}

async function runHold(_db: AppDb, _mint: string): Promise<void> {
  // Leftover hold_check jobs drain as no-ops so they cannot fail the queue or spend Helius credits.
}

async function runTradeRecheck(db: AppDb, mint: string): Promise<void> {
  const token = await getToken(db, mint);
  if (!token || token.status === "rejected_junk") return;
  if (token.status === "seen") {
    await runT0(db, mint, false);
    return;
  }
  const snap = await loadMarket(db, mint, true);
  const now = new Date();
  if (token.status === "archived") {
    if (!shouldRevive(snap.volH1, snap.liqUsd)) {
      await updateToken(db, mint, {
        lastCheckedAt: now,
        ...quoteFields(token, snap),
        lastLiqUsd: snap.liqUsd,
        lastVolH1: snap.volH1,
        lastVolM5: snap.volM5,
        ...missingMetadata(token, snap),
      });
      return;
    }
    await updateToken(db, mint, {
      status: "watching",
      reviveCount: token.reviveCount + 1,
      revivedAt: now,
    });
    if (!token.entryAt) await copyFirstAlertToEntry(db, mint);
    await applyRefresh(db, mint, snap, "trade_recheck");
    await insertCheck(db, {
      mint,
      stage: "revive",
      passed: true,
      flags: { volH1: snap.volH1, liqUsd: snap.liqUsd, entryReset: false, trigger: "wallet_trade" },
      payload: snap,
    });
    return;
  }
  await applyRefresh(db, mint, snap, "trade_recheck");
}

async function dispatch(db: AppDb, job: ClaimedJob): Promise<void> {
  const mint = typeof job.payload.mint === "string" ? job.payload.mint : "";
  const signature = typeof job.payload.signature === "string" ? job.payload.signature : "";
  const retry = job.payload.retry === true;
  switch (job.type) {
    case "parse":
      await runParse(db, signature);
      return;
    case "parse_rpc":
      await runParseRpc(db, signature);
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
        await dispatch(db, job);
        await finishJob(db, job.id);
        tally(job.type, "done");
        done += 1;
      } catch (error) {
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

export async function processQueue(db: AppDb, limit = 12, budgetMs = 8_000): Promise<QueueRun> {
  if (budgetMs <= 0 || limit <= 0) return emptyQueueRun(db);
  const deadline = Date.now() + budgetMs;
  let claimed = 0;
  let done = 0;
  let released = 0;
  let failed = 0;
  const byType: Record<string, TypeTally> = {};
  await sweepStaleJobs(db);
  await requeueVersionedParseFailures(db);
  await requeueStaleParseRpc(db, 40);
  await backfillOrphanMints(db, 40);
  await rescueStuckSeenTokens(db, 40);
  while (Date.now() + CLAIM_HEADROOM_MS < deadline) {
    const jobs = await claimJobs(db, limit);
    if (jobs.length === 0) break;
    claimed += jobs.length;
    const batch = await runClaimed(db, jobs, deadline);
    await flushAlerts(db, deadline);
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
    if (batch.rpcBlocked) break;
  }
  return {
    claimed,
    done,
    released,
    failed,
    pending: await countPendingJobs(db),
    byType: await withPending(db, byType),
  };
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

export async function runCron(db: AppDb, route: CronRoute) {
  await markPipelineRun(db, route, "start");
  const started = Date.now();
  const holder = `${route}:${crypto.randomUUID()}`;
  // Wallet polling has its own lease (pipeline_lock id 2) and a hard 45s budget, so slow recheck/gains runs holding the shared lease can never skip a wallet poll.
  let walletPolled: Awaited<ReturnType<typeof pollWallets>> | null = null;
  if (route === "poll") {
    const walletHolder = `wallets:${crypto.randomUUID()}`;
    if (await tryWalletLease(db, walletHolder)) {
      try {
        const r = await withCronDeadline(() => pollWallets(db, WALLET_POLL_LIMIT, { deadline: Date.now() + POLL_WALLET_BUDGET_MS }), 45_000);
        walletPolled = r.timedOut ? null : r.value;
      } catch (error) {
        console.warn("[keel] wallet poll failed", error instanceof Error ? error.message.slice(0, 120) : "error");
      } finally {
        await releaseWalletLease(db, walletHolder);
      }
    }
  }
  const held = await tryDrainLease(db, holder);
  if (!held) {
    const queue = await emptyQueueRun(db);
    queue.heldLease = false;
    await markPipelineRun(db, route, "finish");
    return { route, heldLease: false, polled: walletPolled, queue };
  }
  try {
    const raced = await withCronDeadline(async () => {
    try { await loadScoreContexts(db); } catch (error) {
      console.warn("[keel] score context", error instanceof Error ? error.message : "load failed");
    }
    // Prices first, before queue work can eat the budget: Conf80-ready tokens every run, the whole watch list on gains.
    const prices = await refreshPricesFirst(db, route, started);
    // The main wallet is also polled on gains and recheck (one signature call, cursor-deduped), so its buys land every few minutes, not every 10.
    const mainPoll = route === "recheck" || route === "gains" ? await pollMainWallet(db) : null;
    if (route === "recheck") {
      const queue = await runRecheck(db, started);
      queue.heldLease = true;
      const multi = await runMultiIntelStep(db);
      const conf80 = await runConf80Step(db, started + 90_000);
      let lifecycle: { synced: number } | null = null;
      try {
        const { syncLifecycles } = await import("@/lib/lifecycle/sync");
        lifecycle = await syncLifecycles(db);
      } catch (error) {
        console.warn("[keel] lifecycle", error instanceof Error ? error.message : "sync failed");
      }
      const ntfy = await flushNtfyAlerts(db);
      const aplus = await runAPlusStep(db);
      // Locked / Intel tokens keep fresh GMGN score rows even off the rank list. Runs last, away from the cron-kick burst.
      const watch = await runGmgnWatch(db, started + 95_000);
      // Sub-$5K purge (gated by token_purge_control, no external calls). Recheck is the short run, so the backlog clears here too.
      const purge = await (await import("@/lib/purge/sub5k")).runPurgeStep(db, started + 75_000);
      return { route, heldLease: true, polled: null, mainPoll, prices, multi, queue, conf80, lifecycle, ntfy, aplus, watch, purge };
    }
    // Poll is capped at 20s so a backfill can't starve the steps below.
    const polled = walletPolled;
    // Additive, shadow-only GMGN fields + sub-scores. No-op without GMGN_API_KEY. Never throws.
    // Runs before the queue drain: a full queue used to eat the whole budget so GMGN never ran.
    const gmgn = route === "poll" ? await runGmgnStep(db, Math.max(started + 36_000, Date.now() + 14_000)) : null;
    const queue = await drainQueue(db, started);
    queue.heldLease = true;
    // Multi Intel: buys were just parsed by the queue drain, so recount and alert now (one SQL + at most a few pushes).
    const multi = route === "poll" || route === "gains" ? await runMultiIntelStep(db) : null;
    // Live prices + OHLCV peaks run in their own invocation (/api/cron/live, kicked by every cron route), so a
    // long tick can no longer starve candle reads. Additive: lock/refresh Conf 80+ stats. Never throws.
    const conf80 = route === "poll" || route === "gains" ? await runConf80Step(db, started + 90_000) : null;
    let lifecycle: { synced: number } | null = null;
    if (route === "poll" || route === "gains") {
      try {
        const { syncLifecycles } = await import("@/lib/lifecycle/sync");
        lifecycle = await syncLifecycles(db);
      } catch (error) {
        console.warn("[keel] lifecycle", error instanceof Error ? error.message : "sync failed");
      }
    }
    const ntfy = await flushNtfyAlerts(db);
    const aplus = await runAPlusStep(db);
    const watch = route === "gains" ? await runGmgnWatch(db, started + 95_000) : null;
    // Sub-$5K purge: last step of gains, no external calls, off until token_purge_control.enabled. Never throws.
    const purge = route === "gains" ? await (await import("@/lib/purge/sub5k")).runPurgeStep(db, started + 95_000) : null;
    return { route, heldLease: true, prices, multi, polled, mainPoll, queue, gmgn, conf80, lifecycle, ntfy, aplus, watch, purge };
    });
    if (raced.timedOut) {
      console.warn(`[keel] ${route} hit ${CRON_HARD_DEADLINE_MS}ms hard deadline; releasing lease`);
      return { route, heldLease: true, timedOut: true, polled: null, queue: { claimed: 0, done: 0, released: 0, failed: 0, pending: 0, heldLease: true, byType: {} } };
    }
    return raced.value;
  } finally {
    await releaseDrainLease(db, holder);
    await markPipelineRun(db, route, "finish");
  }
}

async function pollMainWallet(db: AppDb): Promise<{ signatures: number; queued: number } | null> {
  try {
    const r = await pollWallets(db, 1, { deadline: Date.now() + 8_000, only: [MAIN_WALLET] });
    return { signatures: r.signatures, queued: r.queued };
  } catch (error) {
    console.warn(`[keel] main wallet poll failed ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
    return null;
  }
}

async function refreshPricesFirst(db: AppDb, route: CronRoute, started: number): Promise<{ updated: number; ready?: number } | null> {
  if (route === "archive") return null;
  try {
    if (route === "gains") {
      // In-band first (full refresh), then due dust. Dust quotes are one batched write, so the same
      // ~36s window can cover the hourly dust book after the in-band prefix. The deadline still stops the pass.
      const r = await refreshGains(db, { limit: GAINS_BOOK_LIMIT, deadline: started + 40_000, reserveMs: 4_000 });
      return { updated: r.updated };
    }
    // Poll/recheck: Conf80 "ready, waiting for $11K" tokens every tick (one batched Dex call per 30),
    // so the lock fires on the first tick their MC crosses the minimum.
    // Multi Intel tokens (2+ tracked wallets bought) ride the same priority refresh, first.
    // Hot lane: tokens locked in the last 24h and watching tokens at conf >= 78 / MC >= $8K, stalest first (cap 60),
    // so a locked runner's confidence is recomputed every 3-7 min instead of waiting for the 15-min round-robin.
    if (route === "recheck") {
      try {
        const majors = await excludeMajors(db);
        if (majors) console.info(`[keel] majors excluded ${majors}`);
      } catch (error) {
        console.warn(`[keel] majors sweep failed ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
      }
    }
    const multi = await multiIntelMints(db, 40);
    const ready = await conf80ReadyMints(db);
    const hot = await hotLaneMints(db);
    // Order matters when the time budget runs out: ready-to-lock, then the hot lane (locked first), then Multi Intel.
    const mints = [...new Set([...ready.slice(0, 40), ...hot, ...multi])].slice(0, 140);
    if (!mints.length) return { updated: 0, ready: 0 };
    const r = await refreshGains(db, { mints, deadline: Date.now() + 28_000, reserveMs: 4_000 });
    return { updated: r.updated, ready: mints.length };
  } catch (error) {
    console.warn(`[keel] price refresh failed ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
    return { updated: 0 };
  }
}

const RECHECK_QUEUE_BUDGET_MS = 70_000;
const RECHECK_DEADLINE_MS = 100_000;

/**
 * Recheck stays inside the 100s hard deadline: priority drain first (capped at 70s),
 * then the shadow verdict batch only with the time left. Each model attempt is
 * capped at 15s and by that same deadline. At most two judgements.
 */
export async function runRecheck(
  db: AppDb,
  startedAt = Date.now(),
): Promise<QueueRun & { aiStored: number; aiSkipped: number; aiAttempted: number }> {
  const deadlineMs = startedAt + RECHECK_DEADLINE_MS;
  const queueBudget = Math.max(0, Math.min(RECHECK_QUEUE_BUDGET_MS, deadlineMs - Date.now()));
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

export async function applyRefresh(db: AppDb, mint: string, snap: MarketSnapshot, stage: string, targetAt: Date | null = null): Promise<void> {
  const token = await getToken(db, mint);
  if (!token) return;
  const now = new Date();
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
  await persistMarketCheck(db, mint, patch, {
    mint,
    stage,
    passed: true,
    flags: { liqUsd: snap.liqUsd, volH1: snap.volH1, priceUsd: snap.priceUsd },
    payload: { snap, score: patch.scoreBreakdown, targetAt },
  });
}

export async function refreshGains(
  db: AppDb,
  options?: { limit?: number; deadline?: number; mints?: string[]; reserveMs?: number },
): Promise<{ updated: number; error?: string }> {
  // Reserve time for the provider's inline wait + 8s request timeout and writes.
  const deadline = options?.deadline ?? Date.now() + 30_000;
  const reserve = options?.reserveMs ?? 12_000;
  const canFetch = () => Date.now() + reserve < deadline;
  if (!canFetch()) return { updated: 0 };
  // Select once: an unsuccessful oldest token must not monopolise this run.
  const mints = options?.mints ?? (await gainRefreshMints(db, options?.limit ?? 200));
  let updated = 0;
  let jupiterAvailable = true;
  for (let index = 0; index < mints.length && canFetch(); index += 30) {
    const batchMints = mints.slice(index, index + 30);
    const snaps = new Map<string, MarketSnapshot>();
    let dexLimited = false;
    let dexError: unknown;
    try {
      const batch = await getDexSnapshots(db, batchMints);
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
        const prices = fallbackMints.length ? await getJupiterPrices(db, fallbackMints) : new Map();
        for (const [mint, price] of prices) {
          const snap = { ...emptySnapshot("jupiter"), observedAt: price.observedAt };
          snaps.set(mint, { ...snap, priceUsd: price.priceUsd, liqUsd: snap.liqUsd ?? price.liquidity });
        }
      } catch {
        jupiterAvailable = false;
      }
    }
    if (snaps.size === 0 && dexError && !dexLimited) throw dexError;
    // Persist each batch before fetching another. Quoted prices are not written after the
    // deadline. A slow-lane miss only stamps slow_checked_at (no MC), including misses already
    // fetched when the clock runs out, so the same no-quote rows are not first again next tick.
    const lanes = await tokenRefreshLanes(db, batchMints);
    const misses: string[] = [];
    const cheap: Parameters<typeof applySlowLaneQuotes>[1] = [];
    for (const mint of batchMints) {
      const snap = snaps.get(mint);
      const noQuote = !snap || (positive(snap.priceUsd) == null && positive(snap.mcapUsd) == null);
      const lane = lanes.get(mint);
      const slow = !!lane && lane.priority === false && isSlowLaneMcap(lane.mcap);
      // A 90+ name under $5K is still scored on the hourly pass. Ordinary dust only needs the MC.
      const scoreDust = (lane?.confidence ?? 0) >= SLOW_LANE_FULL_CONF;
      if (noQuote && slow && snap && !dexLimited) {
        misses.push(mint);
        continue;
      }
      if (Date.now() + 1_000 >= deadline) continue;
      // An empty response is not a successful market observation. Priority and in-band misses
      // stay unstamped so the next tick retries them.
      if (noQuote) {
        await insertCheck(db,{mint,stage:"gain_refresh_unavailable",passed:false,flags:{missingQuote:true},payload:{snap:emptySnapshot("unavailable")}});
        continue;
      }
      if (slow && !scoreDust && mcapStillSlow(positive(snap.mcapUsd))) {
        cheap.push({
          mint,
          price: positive(snap.priceUsd),
          mcap: positive(snap.mcapUsd),
          liq: positive(snap.liqUsd),
          pairs: snap.pairCount,
          at: snap.observedAt ?? new Date().toISOString(),
        });
        updated += 1;
        continue;
      }
      await applyRefresh(db, mint, snap, "gain_refresh");
      updated += 1;
    }
    if (misses.length) await stampSlowLaneMisses(db, misses);
    if (cheap.length) await applySlowLaneQuotes(db, cheap);
    await flushAlerts(db, deadline);
    if (dexLimited) break;
  }
  return { updated };
}

export async function runArchiveAndRevive(
  db: AppDb,
  options?: { deadline?: number; dueLimit?: number; reviveLimit?: number },
): Promise<{ archived: number; revived: number; promoted: number }> {
  let archived = 0;
  let revived = 0;
  let promoted = 0;
  const due = await archiveCandidates(db, options?.dueLimit ?? 40);
  for (const mint of due) {
    if (options?.deadline != null && Date.now() + 1_000 > options.deadline) break;
    const token = await getToken(db, mint);
    if (!token) continue;
    let snap: MarketSnapshot;
    try {
      snap = await loadMarket(db, mint, false);
    } catch (error) {
      if (error instanceof RateLimitError) break;
      continue;
    }
    const now = new Date();
    const patch = marketPatch(token, snap, null, now, { keepPerformance: skipPerformance(token, null) });
    if (token.status === "candidate") {
      const review = noteCandidate(token, snap, patch, now, true);
      if (review.demote) {
        patch.status = "archived";
        patch.archiveReason = review.reason;
        patch.archivedAt = now;
        archived += 1;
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
          promoted += 1;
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
        archived += 1;
      }
    }
    const copyEntry = patch.status === "watching" && token.status !== "watching" && !token.entryAt;
    await updateToken(db, mint, patch);
    if (copyEntry) await copyFirstAlertToEntry(db, mint);
  }

  const archivedMints = await reviveCandidates(db, options?.reviveLimit ?? 30);
  for (const mint of archivedMints) {
    if (options?.deadline != null && Date.now() + 1_000 > options.deadline) break;
    const token = await getToken(db, mint);
    if (!token || token.status !== "archived") continue;
    let snap: MarketSnapshot;
    try {
      snap = await loadMarket(db, mint, false);
    } catch (error) {
      if (error instanceof RateLimitError) break;
      continue;
    }
    if (!shouldRevive(snap.volH1, snap.liqUsd)) {
      await updateToken(db, mint, {
        lastCheckedAt: new Date(),
        lastLiqUsd: snap.liqUsd,
        lastVolH1: snap.volH1,
        ...quoteFields(token, snap),
        ...missingMetadata(token, snap),
      });
      continue;
    }
    const now = new Date();
    await updateToken(db, mint, {
      status: "watching",
      reviveCount: token.reviveCount + 1,
      revivedAt: now,
      lastCheckedAt: now,
      ...quoteFields(token, snap),
      lastLiqUsd: snap.liqUsd,
      lastVolH1: snap.volH1,
      lastVolM5: snap.volM5,
      ...missingMetadata(token, snap),
    });
    if (!token.entryAt) await copyFirstAlertToEntry(db, mint);
    await insertCheck(db, {
      mint,
      stage: "revive",
      passed: true,
      flags: { volH1: snap.volH1, liqUsd: snap.liqUsd, entryReset: false },
      payload: snap,
    });
    revived += 1;
  }
  await pruneStorage(db);
  return { archived, revived, promoted };
}

export async function archiveToken(db: AppDb, mint: string): Promise<TokenRecord | null> {
  const token = await getToken(db, mint);
  if (!token) return null;
  if (token.status === "rejected_junk") return token;
  const now = new Date();
  await updateToken(db, mint, { status: "archived", archiveReason: "manual", archivedAt: now });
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
  const patch = marketPatch(token, snap.pairCount > 0 ? snap : { ...snap, priceUsd: token.lastPriceUsd, mcapUsd: token.lastMcapUsd, liqUsd: token.lastLiqUsd, volH1: token.lastVolH1, volM5: token.lastVolM5, buysM5: token.lastBuysM5, sellsM5: token.lastSellsM5, buysH1: token.lastBuysH1, sellsH1: token.lastSellsH1 }, null, now, {
    keepPerformance: skipPerformance(token, null),
  });
  patch.status = "watching";
  patch.reviveCount = token.reviveCount + 1;
  patch.revivedAt = now;
  if (!token.entryAt && !token.firstAlertAt) {
    delete patch.gainPct;
    delete patch.gainBasis;
    delete patch.athPriceUsd;
    delete patch.athMcapUsd;
    delete patch.athGainPct;
    delete patch.athAt;
  }
  await updateToken(db, mint, patch);
  if (!token.entryAt) await copyFirstAlertToEntry(db, mint);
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
  deadline?: number,
): Promise<{ rows: SignatureRow[]; exhausted: boolean; newest: string | null; blocked: boolean }> {
  if (deadline != null && Date.now() + 2_000 > deadline) {
    return { rows: [], exhausted: false, newest: null, blocked: false };
  }
  let batch: SignatureRow[];
  try {
    batch = await getSignatures(db, address, until, null, signaturePageSize(until));
  } catch (error) {
    if (error instanceof RateLimitError) return { rows: [], exhausted: false, newest: null, blocked: true };
    throw error;
  }
  const newest = batch[0]?.signature ?? null;
  return { rows: batch, exhausted: batch.length < signaturePageSize(until), newest, blocked: false };
}

async function storePolledSignatures(
  db: AppDb,
  wallet: string,
  rows: SignatureRow[],
  room: number,
): Promise<{ signatures: number; queued: number }> {
  let signatures = 0;
  let queued = 0;
  const fresh = newSignatures([], rows.map((row) => row.signature));
  for (const row of rows) {
    if (!fresh.includes(row.signature)) continue;
    const err = Boolean(row.err);
    const inserted = await insertRawEvent(db, {
      signature: row.signature,
      slot: row.slot ?? null,
      blockTime: row.blockTime ? new Date(row.blockTime * 1000) : null,
      err,
      programs: [],
      source: null,
      wallet,
      mint: null,
      side: "unknown",
      solDelta: null,
      tokenDelta: null,
      decimals: null,
      venue: { venue: null, graduated: false },
      raw: { polled: true, err: row.err ?? null },
    });
    if (!inserted) continue;
    signatures += 1;
    if (!err && queued < room) {
      await enqueueJob(db, "parse_rpc", { signature: row.signature }, new Date());
      queued += 1;
    }
  }
  return { signatures, queued };
}

export async function pollWallets(
  db: AppDb,
  walletLimit = WALLET_POLL_LIMIT,
  options?: { deadline?: number; concurrency?: number; only?: string[] },
): Promise<{ wallets: number; signatures: number; queued: number; throttled: number; skipped: number; blocked: boolean }> {
  const deadline = options?.deadline ?? Date.now() + POLL_WALLET_BUDGET_MS;
  const concurrency = Math.max(1, options?.concurrency ?? WALLET_POLL_CONCURRENCY);
  await dropStaleParseRpc(db, STALE_PARSE_RPC_MINUTES);
  const rows = await enabledWallets(db, walletLimit, options?.only);
  let signatures = 0;
  let queued = 0;
  let throttled = 0;
  let skipped = 0;
  let pending = await countPendingParseRpc(db);
  let blocked = false;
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
      return;
    }
    try {
      const until = wallet.last_signature;
      const tip = await walkSignatures(db, wallet.address, until, deadline);
      if (tip.blocked) {
        await locked(async () => {
          await markWalletPolled(db, wallet.address, null, null);
          blocked = true;
          skipped += 1;
        });
        return;
      }
      await locked(async () => {
        if (blocked) { skipped += 1; return; }
        const room = parseRpcRoom(pending, PARSE_RPC_CEILING);
        const stored = await storePolledSignatures(db, wallet.address, tip.rows, Math.max(0, room));
        signatures += stored.signatures;
        queued += stored.queued;
        pending += stored.queued;
        const checkpoint = planWalletPoll({
          previousCursor: until,
          newest: tip.newest,
          fetched: tip.rows.length,
          cap: signaturePageSize(until),
          exhausted: tip.exhausted,
        });
        const burst = checkpoint.throttled || Boolean(wallet.resume_before);
        await markWalletPolled(db, wallet.address, checkpoint.lastSignature, null, burst);
        if (burst) throttled += 1;
      });
    } catch (error) {
      await locked(async () => {
        await markWalletPolled(db, wallet.address, null, null);
        if (error instanceof RateLimitError) blocked = true;
      });
      if (!(error instanceof RateLimitError)) {
        console.warn(`[keel] poll failed for ${wallet.address}`, redactSecrets(error instanceof Error ? error.message : "poll failed"));
      }
    }
  });
  return { wallets: rows.length, signatures, queued, throttled, skipped, blocked };
}
