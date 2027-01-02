import {graduationRecheckMints} from "@/lib/graduation/watch";
import { isProConfidence, recordProConfidence } from "@/lib/pro-alerts/readings";
import { alertsEnabled, recordCheckAlert, captureObservation } from "@/lib/alerts/store";
import { and, asc, desc, eq, sql, getTableColumns } from "drizzle-orm";
import { canonicalMarketClockFence } from "@/lib/db/market-cas";
import type { AppDb } from "@/lib/db/index";
import {
  pipelineJobs,
  providerCalls,
  rawEvents,
  tokenChecks,
  tokens,
  wallets,
} from "@/lib/db/schema";
import { asBoolean, asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { compareCandidates, type AlertPath, type CapRegime, type PathMark } from "@/lib/logic/confidence";
import { validMarketReceipt, trueMarketCap, type MarketReceipt } from "@/lib/logic/market-receipt.mjs";
import type { CheckpointReceipts } from "@/lib/logic/observation-clock";
import type { ScoreBreakdown } from "@/lib/logic/score";
import type { NormalizedEvent } from "@/lib/logic/parse";
import { positive } from "@/lib/logic/gains";
import { planDiscovery, isQuoteMint } from "@/lib/logic/junk";
import { blankToNull, httpsUrl } from "@/lib/logic/metadata";
import { parseSocials, type TokenSocials } from "@/lib/logic/quality";
import { SECONDARY_POLL_MINUTES, type PollTier } from "@/lib/logic/poll-guard";
import { JOB_PRIORITY_SQL } from "@/lib/logic/queue";
import { isMultiIntelActive } from "@/lib/multi-intel";
import { TRADE_RECHECK_DEDUPE_MS } from "@/lib/logic/trade-touch";
import { venueFromPrograms } from "@/lib/logic/venue";

export type TokenRecord = {
  /** Internal optimistic row revision captured by getToken. Non-enumerable at runtime. */
  rowRevision?: string;
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number | null;
  firstSeenAt: Date | null;
  firstSeenReceivedAt?: Date | null;
  firstSeenQuoteAt?: Date | null;
  checkpointObservations?: CheckpointReceipts | null;
  firstSeenPriceUsd: number | null;
  firstSeenMcapUsd: number | null;
  sniperBuyPriceUsd: number | null;
  sniperBuyMcapUsd: number | null;
  sniperBuySol: number | null;
  sniperBuyTx: string | null;
  sniperBuyAt: Date | null;
  sniperWallet: string | null;
  entryAt: Date | null;
  entryPriceUsd: number | null;
  entryMcapUsd: number | null;
  status: string;
  score: number;
  scoreBreakdown: ScoreBreakdown | null;
  lastPriceUsd: number | null;
  lastMcapUsd: number | null;
  lastLiqUsd: number | null;
  lastVolM5: number | null;
  lastVolH1: number | null;
  lastVolH24: number | null;
  lastBuysM5: number | null;
  lastSellsM5: number | null;
  lastBuysH1: number | null;
  lastSellsH1: number | null;
  lastBuyersEstimate: number | null;
  priceAt?: Date | null;
  mcapAt?: Date | null;
  marketReceipt?: MarketReceipt | null;
  lastCheckedAt: Date | null;
  gainPct: number | null;
  gainBasis: "price" | "mcap" | null;
  athPriceUsd: number | null;
  athMcapUsd: number | null;
  athGainPct: number | null;
  athAt: Date | null;
  archiveReason: string | null;
  archivedAt: Date | null;
  reviveCount: number;
  revivedAt: Date | null;
  sniperStillHolding: boolean | null;
  venue: string | null;
  dexId: string | null;
  marketSource: string | null;
  graduated: boolean;
  t5VolM5: number | null;
  weakSince: Date | null;
  holdCheckedAt: Date | null;
  pairCount: number | null;
  topHolderPct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  rugcheckNormalised: number | null;
  firstAlertAt: Date | null;
  firstAlertPriceUsd: number | null;
  firstAlertMcapUsd: number | null;
  confidence: number | null;
  confidencePending: number | null;
  confidenceReasons: string[];
  capRegime: CapRegime | null;
  alertPath: AlertPath | null;
  weakRechecks: number;
  scorePending: number | null;
  socials: TokenSocials | null;
  promotionHits: string | null;
  lastPriceChangeH1: number | null;
  pairCreatedAt: Date | null;
  rugInsiders: number | null;
  top10Pct: number | null;
  insiderSupplyPct: number | null;
  totalHolders: number | null;
  rugFullAt: Date | null;
};

type TokenRow = typeof tokens.$inferSelect;

function recentSourceHolding(v:unknown):boolean {
 const at=asDate(v)?.getTime();return at!=null&&at<=Date.now()&&at>=Date.now()-86400000;
}
export function mapToken(row: TokenRow | Record<string, unknown>): TokenRecord {
  const source = row as Record<string, unknown>;
  const basis = source.gainBasis ?? source.gain_basis;
  return {
    mint: String(source.mint),
    symbol: blankToNull(source.symbol as string | null),
    name: blankToNull(source.name as string | null),
    imageUrl: httpsUrl((source.imageUrl as string | null) ?? (source.image_url as string | null)),
    decimals: asNumber(source.decimals),
    firstSeenAt: asDate(source.firstSeenAt ?? source.first_seen_at),
    firstSeenReceivedAt: asDate(source.firstSeenReceivedAt ?? source.first_seen_received_at),
    firstSeenQuoteAt: asDate(source.firstSeenQuoteAt ?? source.first_seen_quote_at),
    checkpointObservations: asJson<CheckpointReceipts>(source.checkpointObservations ?? source.checkpoint_observations),
    firstSeenPriceUsd: asNumber(source.firstSeenPriceUsd ?? source.first_seen_price_usd),
    firstSeenMcapUsd: asNumber(source.firstSeenMcapUsd ?? source.first_seen_mcap_usd),
    sniperBuyPriceUsd: asNumber(source.sniperBuyPriceUsd ?? source.sniper_buy_price_usd),
    sniperBuyMcapUsd: asNumber(source.sniperBuyMcapUsd ?? source.sniper_buy_mcap_usd),
    sniperBuySol: asNumber(source.sniperBuySol ?? source.sniper_buy_sol),
    sniperBuyTx: (source.sniperBuyTx as string | null) ?? (source.sniper_buy_tx as string | null) ?? null,
    sniperBuyAt: asDate(source.sniperBuyAt ?? source.sniper_buy_at),
    sniperWallet: (source.sniperWallet as string | null) ?? (source.sniper_wallet as string | null) ?? null,
    entryAt: asDate(source.entryAt ?? source.entry_at),
    entryPriceUsd: asNumber(source.entryPriceUsd ?? source.entry_price_usd),
    entryMcapUsd: asNumber(source.entryMcapUsd ?? source.entry_mcap_usd),
    status: String(source.status),
    score: asNumber(source.score) ?? 50,
    scoreBreakdown: asJson<ScoreBreakdown>(source.scoreBreakdown ?? source.score_breakdown),
    lastPriceUsd: asNumber(source.lastPriceUsd ?? source.last_price_usd),
    lastMcapUsd: asNumber(source.lastMcapUsd ?? source.last_mcap_usd),
    lastLiqUsd: asNumber(source.lastLiqUsd ?? source.last_liq_usd),
    lastVolM5: asNumber(source.lastVolM5 ?? source.last_vol_m5),
    lastVolH1: asNumber(source.lastVolH1 ?? source.last_vol_h1),
    lastVolH24: asNumber(source.lastVolH24 ?? source.last_vol_h24),
    lastBuysM5: asNumber(source.lastBuysM5 ?? source.last_buys_m5),
    lastSellsM5: asNumber(source.lastSellsM5 ?? source.last_sells_m5),
    lastBuysH1: asNumber(source.lastBuysH1 ?? source.last_buys_h1),
    lastSellsH1: asNumber(source.lastSellsH1 ?? source.last_sells_h1),
    lastBuyersEstimate: asNumber(source.lastBuyersEstimate ?? source.last_buyers_estimate),
    priceAt: asDate(source.priceAt ?? source.price_at),
    mcapAt: asDate(source.mcapAt ?? source.mcap_at),
    marketReceipt: asJson<MarketReceipt>(source.marketReceipt ?? source.market_receipt),
    lastCheckedAt: asDate(source.lastCheckedAt ?? source.last_checked_at),
    gainPct: asNumber(source.gainPct ?? source.gain_pct),
    gainBasis: basis === "price" || basis === "mcap" ? basis : null,
    athPriceUsd: asNumber(source.athPriceUsd ?? source.ath_price_usd),
    athMcapUsd: asNumber(source.athMcapUsd ?? source.ath_mcap_usd),
    athGainPct: asNumber(source.athGainPct ?? source.ath_gain_pct),
    athAt: asDate(source.athAt ?? source.ath_at),
    archiveReason: (source.archiveReason as string | null) ?? (source.archive_reason as string | null) ?? null,
    archivedAt: asDate(source.archivedAt ?? source.archived_at),
    reviveCount: asNumber(source.reviveCount ?? source.revive_count) ?? 0,
    revivedAt: asDate(source.revivedAt ?? source.revived_at),
    sniperStillHolding: recentSourceHolding(source.sniperHoldingObservedAt ?? source.sniper_holding_observed_at) ? asBoolean(source.sniperStillHolding ?? source.sniper_still_holding) : null,
    venue: (source.venue as string | null) ?? null,
    dexId: (source.dexId as string | null) ?? (source.dex_id as string | null) ?? null,
    marketSource: (source.marketSource as string | null) ?? (source.market_source as string | null) ?? null,
    graduated: Boolean(source.graduated),
    t5VolM5: asNumber(source.t5VolM5 ?? source.t5_vol_m5),
    weakSince: asDate(source.weakSince ?? source.weak_since),
    holdCheckedAt: asDate(source.holdCheckedAt ?? source.hold_checked_at),
    pairCount: asNumber(source.pairCount ?? source.pair_count),
    topHolderPct: asNumber(source.topHolderPct ?? source.top_holder_pct),
    mintRevoked: asBoolean(source.mintRevoked ?? source.mint_revoked),
    freezeRevoked: asBoolean(source.freezeRevoked ?? source.freeze_revoked),
    rugcheckNormalised: asNumber(source.rugcheckNormalised ?? source.rugcheck_normalised),
    firstAlertAt: asDate(source.firstAlertAt ?? source.first_alert_at),
    firstAlertPriceUsd: asNumber(source.firstAlertPriceUsd ?? source.first_alert_price_usd),
    firstAlertMcapUsd: asNumber(source.firstAlertMcapUsd ?? source.first_alert_mcap_usd),
    confidence: asNumber(source.confidence),
    confidencePending: asNumber(source.confidencePending ?? source.confidence_pending),
    confidenceReasons: asStringList(source.confidenceReasons ?? source.confidence_reasons),
    capRegime: asRegime(source.capRegime ?? source.cap_regime),
    alertPath: asAlertPath(source.alertPath ?? source.alert_path),
    weakRechecks: asNumber(source.weakRechecks ?? source.weak_rechecks) ?? 0,
    scorePending: asNumber(source.scorePending ?? source.score_pending),
    socials: parseSocials(source.socials),
    promotionHits:
      ((source.promotionHits as string | null) ?? (source.promotion_hits as string | null) ?? null) || null,
    lastPriceChangeH1: asNumber(source.lastPriceChangeH1 ?? source.last_price_change_h1),
    pairCreatedAt: asDate(source.pairCreatedAt ?? source.pair_created_at),
    rugInsiders: asNumber(source.rugInsiders ?? source.rug_insiders),
    top10Pct: asNumber(source.top10Pct ?? source.top10_pct),
    insiderSupplyPct: asNumber(source.insiderSupplyPct ?? source.insider_supply_pct),
    totalHolders: asNumber(source.totalHolders ?? source.total_holders),
    rugFullAt: asDate(source.rugFullAt ?? source.rug_full_at),
  };
}

function asStringList(value: unknown): string[] {
  const parsed = asJson<unknown>(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === "string");
}

function asRegime(value: unknown): CapRegime | null {
  return value === "fresh" || value === "mid" || value === "extended" ? value : null;
}

function asAlertPath(value: unknown): AlertPath | null {
  const parsed = asJson<Record<string, unknown>>(value);
  if (!parsed || typeof parsed !== "object") return null;
  const path: AlertPath = {};
  for (const stage of ["t5", "t15", "t60"] as const) {
    const mark = parsed[stage];
    if (mark === "held" || mark === "soft" || mark === "dumped") path[stage] = mark as PathMark;
  }
  return Object.keys(path).length > 0 ? path : null;
}

export async function getToken(db: AppDb, mint: string): Promise<TokenRecord | null> {
  const rows = await db.select({...getTableColumns(tokens),rowRevision:sql<string>`xmin::text`}).from(tokens).where(eq(tokens.mint,mint)).limit(1);
  if(!rows[0])return null;
  const token=mapToken(rows[0]);Object.defineProperty(token,"rowRevision",{value:rows[0].rowRevision,enumerable:false});return token;
}

export async function insertTokenIfNew(
  db: AppDb,
  values: typeof tokens.$inferInsert,
): Promise<boolean> {
  const inserted = await db.insert(tokens).values(values).onConflictDoNothing({ target: tokens.mint }).returning();
  return inserted.length > 0;
}

export type TokenPatch = Partial<{
  priceAt: Date | null;
  mcapAt: Date | null;
  marketReceipt: MarketReceipt | null;
  firstSeenQuoteAt: Date | null;
  entryAt: Date | null;
  entryPriceUsd: number | null;
  entryMcapUsd: number | null;
  checkpointObservations: CheckpointReceipts | null;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number | null;
  status: string;
  score: number;
  scoreBreakdown: ScoreBreakdown | null;
  firstSeenPriceUsd: number | null;
  firstSeenMcapUsd: number | null;
  sniperBuyPriceUsd: number | null;
  sniperBuyMcapUsd: number | null;
  lastPriceUsd: number | null;
  lastMcapUsd: number | null;
  lastLiqUsd: number | null;
  lastVolM5: number | null;
  lastVolH1: number | null;
  lastVolH24: number | null;
  lastBuysM5: number | null;
  lastSellsM5: number | null;
  lastBuysH1: number | null;
  lastSellsH1: number | null;
  lastBuyersEstimate: number | null;
  lastCheckedAt: Date | null;
  gainPct: number | null;
  gainBasis: string | null;
  athPriceUsd: number | null;
  athMcapUsd: number | null;
  athGainPct: number | null;
  athAt: Date | null;
  archiveReason: string | null;
  archivedAt: Date | null;
  reviveCount: number;
  revivedAt: Date | null;
  sniperStillHolding: boolean | null;
  venue: string | null;
  dexId: string | null;
  marketSource: string | null;
  graduated: boolean;
  t5VolM5: number | null;
  weakSince: Date | null;
  holdCheckedAt: Date | null;
  pairCount: number | null;
  topHolderPct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  rugcheckNormalised: number | null;
  firstAlertAt: Date | null;
  firstAlertPriceUsd: number | null;
  firstAlertMcapUsd: number | null;
  confidence: number | null;
  confidencePending: number | null;
  confidenceReasons: string[] | null;
  capRegime: CapRegime | null;
  alertPath: AlertPath | null;
  weakRechecks: number;
  scorePending: number | null;
  socials: TokenSocials | null;
  promotionHits: string | null;
  lastPriceChangeH1: number | null;
  pairCreatedAt: Date | null;
  rugInsiders: number | null;
  top10Pct: number | null;
  insiderSupplyPct: number | null;
  totalHolders: number | null;
  rugFullAt: Date | null;
}>;

/** No unverified/missing observation can erase a previously accepted canonical tuple. */
function marketPatchFence(mint:string,patch:TokenPatch,allowIdentical:boolean){
 const hasMarket=["marketReceipt","priceAt","mcapAt","lastPriceUsd","lastMcapUsd","lastLiqUsd"].some(k=>Object.prototype.hasOwnProperty.call(patch,k));
 if(!hasMarket)return sql`true`;
 const r=patch.marketReceipt;
 if(!r)return sql`market_receipt IS NULL`;
 const clock=r.observedAt,cap=trueMarketCap(r);
 if(!validMarketReceipt(r,mint)||patch.lastMcapUsd!==r.fields.mc||patch.lastLiqUsd!==r.fields.liq||
  (r.fields.price!==null?(patch.lastPriceUsd!==r.fields.price||patch.priceAt?.getTime()!==clock):(patch.lastPriceUsd!==undefined||patch.priceAt!==undefined))||
  (cap!==null?patch.mcapAt?.getTime()!==clock:patch.mcapAt!==null))return sql`false`;
 return canonicalMarketClockFence({receipt:sql`market_receipt`,priceAt:sql`price_at`,mcapAt:sql`mcap_at`,incomingReceipt:sql`${JSON.stringify(r)}::jsonb`,incomingAt:sql`${new Date(clock)}::timestamptz`,allowIdentical});
}
function rowRevisionFence(revision:string|undefined){return revision?sql`xmin::text=${revision}`:sql`false`;}
// Both PostgreSQL drivers support the same projected RETURNING; the union of
// their generic overloads otherwise erases the shared projection signature.
function returningMint(query: {returning():PromiseLike<unknown[]>}){
 return (query as unknown as {returning(fields:{mint:typeof tokens.mint}):PromiseLike<Array<{mint:string}>>}).returning({mint:tokens.mint});
}
export async function updateToken(db: AppDb, mint: string, patch: TokenPatch, expected?:TokenRecord):Promise<boolean> {
 patch=await keepConf80Waiting(db,mint,patch);
 if(!Object.keys(patch).length)return true;
 if(patch.marketReceipt&&!expected?.rowRevision)return false;
 const guard=and(eq(tokens.mint,mint),marketPatchFence(mint,patch,!!expected?.rowRevision),expected?rowRevisionFence(expected.rowRevision):undefined);
 if(isProConfidence(patch.confidence))return db.transaction(async tx=>{
  const saved=await returningMint(tx.update(tokens).set(patch).where(guard));if(!saved.length)return false;
  await recordProConfidence(tx,mint,patch.lastCheckedAt??new Date(),patch.lastMcapUsd??null);return true;
 });
 const saved=await returningMint(db.update(tokens).set(patch).where(guard));return saved.length>0;
}

/** "Ready, waiting for $11K" tokens are never aged out while they pass every other Conf80 check. */
async function keepConf80Waiting(db: AppDb, mint: string, patch: TokenPatch): Promise<TokenPatch> {
  if (patch.status !== "archived" || patch.archiveReason === "manual") return patch;
  if (!(await isConf80Waiting(db, mint)) && !(await isMultiIntelActive(db, mint))) return patch;
  const { status: _s, archiveReason: _r, archivedAt: _a, ...rest } = patch;
  void _s; void _r; void _a;
  return rest;
}

/** Passing every Conf80 check except the $11K minimum, not yet locked. */
export async function isConf80Waiting(db: AppDb, mint: string): Promise<boolean> {
  try {
    const rows = asRows<{ n: unknown }>(await db.execute(sql`SELECT 1 AS n FROM conf80_ready WHERE mint = ${mint} AND locked_at IS NULL AND passing LIMIT 1`));
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Ready-and-waiting Conf80 tokens (any status), highest MC first: refreshed every tick. */
export async function conf80ReadyMints(db: AppDb, limit = 60): Promise<string[]> {
  try {
    const rows = asRows<{ mint: string }>(await db.execute(sql`SELECT mint FROM conf80_ready
      WHERE locked_at IS NULL AND passing ORDER BY last_mcap_usd DESC NULLS LAST LIMIT ${limit}`));
    return rows.map((r) => r.mint);
  } catch {
    return [];
  }
}

/**
 * Entry columns are written only while entry_at is still null.
 * A second call is a no-op even if the prices differ.
 */
export async function stampEntryIfEmpty(
  db: AppDb,
  mint: string,
  quote: { at: Date; priceUsd: number | null; mcapUsd: number | null },
): Promise<void> {
  const price = positive(quote.priceUsd);
  const mcap = positive(quote.mcapUsd);
  const basis = price != null ? "price" : mcap != null ? "mcap" : null;
  const gain = price != null || mcap != null ? 0 : null;
  const athGain = price != null || mcap != null ? 0 : null;
  await db.execute(sql`UPDATE tokens SET
    entry_price_usd = CASE WHEN entry_at IS NULL THEN ${price} ELSE entry_price_usd END,
    entry_mcap_usd = CASE WHEN entry_at IS NULL THEN ${mcap} ELSE entry_mcap_usd END,
    ath_price_usd = CASE WHEN entry_at IS NULL THEN ${price} ELSE ath_price_usd END,
    ath_mcap_usd = CASE WHEN entry_at IS NULL THEN ${mcap} ELSE ath_mcap_usd END,
    ath_at = CASE WHEN entry_at IS NULL THEN ${quote.at} ELSE ath_at END,
    ath_gain_pct = CASE WHEN entry_at IS NULL THEN ${athGain} ELSE ath_gain_pct END,
    gain_pct = CASE WHEN entry_at IS NULL THEN ${gain} ELSE gain_pct END,
    gain_basis = CASE WHEN entry_at IS NULL THEN ${basis} ELSE gain_basis END,
    entry_at = COALESCE(entry_at, ${quote.at})
  WHERE mint = ${mint} AND entry_at IS NULL`);
}

/**
 * Copy the immutable candidate first-alert into a still-empty watching entry.
 * Does not touch ATH or gain. No-ops when entry is already set or the token never became a candidate.
 */
export async function copyFirstAlertToEntry(db: AppDb, mint: string): Promise<void> {
  await db.execute(sql`UPDATE tokens SET
    entry_price_usd = first_alert_price_usd,
    entry_mcap_usd = first_alert_mcap_usd,
    entry_at = first_alert_at
  WHERE mint = ${mint}
    AND entry_at IS NULL
    AND first_alert_at IS NOT NULL`);
}

export async function insertCheck(
  db: AppDb,
  row: {
    mint: string;
    stage: string;
    passed: boolean | null;
    flags: unknown;
    payload: unknown;
    checkedAt?: Date;
  },
): Promise<void> {
  const values = {
    mint: row.mint, stage: row.stage, passed: row.passed,
    flags: row.flags, payload: row.payload, checkedAt: row.checkedAt ?? new Date(),
  };
  if (!alertsEnabled()) { await db.insert(tokenChecks).values(values); return; }
  await db.transaction(async tx => {
    const [inserted] = await tx.insert(tokenChecks).values(values).returning();
    await recordCheckAlert(tx, inserted);
  });
}

/** Commit the current reading and its immutable evidence together. */
export async function persistMarketCheck(db: AppDb, mint: string, patch: TokenPatch, row: Parameters<typeof insertCheck>[1], expected?: { priceAt: Date | null; lastCheckedAt: Date | null; observedAt: Date | null; rowRevision?:string }): Promise<boolean> {
  patch = await keepConf80Waiting(db, mint, patch);
  if(patch.marketReceipt&&!expected?.rowRevision)return false;
  if (expected?.observedAt && (!Number.isFinite(expected.observedAt.getTime()) || expected.observedAt.getTime() > Date.now())) return false;
  const observedAt=expected?.observedAt ?? patch.priceAt ?? null;
  if(expected?.priceAt&&!observedAt)return false;
  // Compare the observation and both clocks atomically with the write. A concurrent
  // update invalidates the precomputed patch rather than allowing stale score/ATH changes.
  const guard=expected ? sql` AND date_trunc('milliseconds',price_at) IS NOT DISTINCT FROM ${expected.priceAt}::timestamptz
    AND date_trunc('milliseconds',last_checked_at) IS NOT DISTINCT FROM ${expected.lastCheckedAt}::timestamptz` : sql``;
  const monotonic=observedAt ? sql` AND (price_at IS NULL OR price_at <= ${observedAt}) AND (price_at IS NULL OR ${patch.priceAt ?? observedAt} >= price_at)` : sql``;
  return db.transaction(async tx => {
    const revision=expected?.rowRevision?sql` AND ${rowRevisionFence(expected.rowRevision)}`:sql``;
    const saved=await tx.update(tokens).set(patch).where(sql`mint = ${mint}${guard}${monotonic}${revision} AND ${marketPatchFence(mint,patch,!!expected?.rowRevision)}`).returning();
    if(!saved.length) return false;
    const [check] = await tx.insert(tokenChecks).values({mint:row.mint,stage:row.stage,passed:row.passed,flags:row.flags,payload:row.payload,checkedAt:row.checkedAt ?? new Date()}).returning();
    if (isProConfidence(patch.confidence)) {
      await recordProConfidence(tx, mint, patch.lastCheckedAt ?? check.checkedAt, patch.lastMcapUsd ?? null);
    }
    if (alertsEnabled()) await recordCheckAlert(tx,check);
    return true;
  });
}

export async function listChecks(db: AppDb, mint: string, limit = 40) {
  const result = await db.execute(sql`SELECT id, mint, checked_at, stage, passed, flags, payload
    FROM token_checks WHERE mint = ${mint}
    ORDER BY checked_at DESC
    LIMIT ${limit}`);
  return asRows<{
    id: number | string;
    mint: string;
    checked_at: Date | string;
    stage: string;
    passed: boolean | null;
    flags: unknown;
    payload: unknown;
  }>(result);
}

export async function insertRawEvent(db: AppDb, event: NormalizedEvent, queueType?: "parse" | "parse_rpc"): Promise<boolean> {
  const persist = async (tx: Pick<AppDb,"insert"|"update"|"execute">) => {
  const inserted = await tx
    .insert(rawEvents)
    .values({
      signature: event.signature,
      wallet: event.wallet,
      slot: event.slot,
      blockTime: event.blockTime,
      err: event.err,
      programs: event.programs,
      mint: event.mint,
      side: event.side,
      solDelta: event.solDelta,
      tokenDelta: event.tokenDelta,
      rawJson: event.raw,
      researchParsedAt: event.side === "buy" || event.side === "sell" ? sql`clock_timestamp()` : null,
    })
    .onConflictDoNothing({ target: rawEvents.signature })
    .returning();
  if (inserted.length > 0) {
    await tx.update(wallets).set({ lastIngestAt: new Date() }).where(eq(wallets.address, event.wallet));
    if (queueType && !event.err) await tx.insert(pipelineJobs).values({type:queueType,payload:{signature:event.signature},runAfter:new Date(),status:"pending",attempts:0}).onConflictDoNothing();
  }
  if (alertsEnabled() && inserted[0]?.mint) {
    await captureObservation(tx, inserted[0].mint, `raw:${event.signature}`, inserted[0].ingestedAt, "raw_event", inserted[0], null);
  }
  return inserted.length > 0;
  };
  return alertsEnabled() || queueType ? db.transaction(persist) : persist(db);
}

/** One poll page is one atomic SQL statement. Existing raw signatures,
 * including terminal unknowns, are never automatically requeued. */
export async function insertPolledPage(db: AppDb, wallet: string, rows: readonly {signature:string;slot?:number;blockTime?:number|null;err?:unknown}[]): Promise<{signatures:number;queued:number}> {
  const valid=rows.filter(row=>row&&typeof row.signature==="string"&&Boolean(row.signature));
  if (!valid.length) return {signatures:0,queued:0};
  const data=valid.map(row=>({signature:row.signature,slot:row.slot??null,block_time:row.blockTime?new Date(row.blockTime*1000).toISOString():null,err:Boolean(row.err),raw_json:{polled:true,err:row.err??null}}));
  const result=await db.execute(sql`
    WITH input AS MATERIALIZED (
      SELECT DISTINCT ON (x.value->>'signature') x.value->>'signature' signature,
        (x.value->>'slot')::bigint slot,(x.value->>'block_time')::timestamptz block_time,
        (x.value->>'err')::boolean err,x.value->'raw_json' raw_json,x.ord
      FROM jsonb_array_elements(${JSON.stringify(data)}::jsonb) WITH ORDINALITY x(value,ord)
      ORDER BY x.value->>'signature',x.ord
    ), inserted AS (
      INSERT INTO raw_events(signature,wallet,slot,block_time,err,programs,side,raw_json)
      SELECT signature,${wallet},slot,block_time,err,ARRAY[]::text[],'unknown',raw_json
      -- Deterministic raw-key acquisition avoids reverse-page overlap deadlocks.
      FROM input ORDER BY signature ON CONFLICT(signature) DO NOTHING RETURNING signature,err
    ), queued AS (
      INSERT INTO pipeline_jobs(type,payload,status,attempts,run_after,created_at)
      SELECT 'parse_rpc',jsonb_build_object('signature',r.signature,'pollTier',COALESCE((SELECT poll_tier FROM wallets WHERE address=${wallet}),'primary')),'pending',0,clock_timestamp(),clock_timestamp()
      FROM inserted r JOIN input i USING(signature) WHERE NOT r.err ORDER BY i.ord
      ON CONFLICT DO NOTHING RETURNING id
    ), wallet_seen AS (
      UPDATE wallets SET last_ingest_at=now() WHERE address=${wallet} AND EXISTS(SELECT 1 FROM inserted)
      RETURNING address
    )
    SELECT (SELECT count(*)::int FROM inserted) signatures,(SELECT count(*)::int FROM queued) queued`);
  const row=asRows<{signatures:number;queued:number}>(result)[0];
  return {signatures:Number(row?.signatures??0),queued:Number(row?.queued??0)};
}

export async function updateRawFromRpc(db: AppDb, event: NormalizedEvent): Promise<void> {
  const persist = async (tx: Pick<AppDb,"update"|"execute">) => {
  const updated = await tx
    .update(rawEvents)
    .set({
      slot: event.slot,
      blockTime: event.blockTime,
      err: event.err,
      programs: event.programs,
      mint: event.mint,
      side: event.side,
      solDelta: event.solDelta,
      tokenDelta: event.tokenDelta,
      rawJson: event.raw && typeof event.raw==="object" && !Array.isArray(event.raw) && (event.raw as Record<string,unknown>).rpc===true && event.tokenAfter!=null && Number.isFinite(event.tokenAfter) && event.tokenAfter>=0 ? {...event.raw,keelSourceBalance:{mint:event.mint,wallet:event.wallet,amount:event.tokenAfter}} : event.raw,
      researchParsedAt: event.side === "buy" || event.side === "sell" ? sql`clock_timestamp()` : null,
    })
    .where(eq(rawEvents.signature, event.signature)).returning();
  if (alertsEnabled() && updated[0]?.mint && (event.side === "buy" || event.side === "sell")) {
    await captureObservation(tx, updated[0].mint, `rpc:${event.signature}`, new Date(), "parsed_transaction", updated[0], null);
  }
  };
  if (alertsEnabled()) await db.transaction(persist); else await persist(db);
}

/** Only the original source wallet's own dated RPC balance can update its holding observation. */
export async function recordSourceHolding(db:AppDb,event:NormalizedEvent):Promise<boolean>{
  if(!event.mint||event.err||!event.blockTime||event.blockTime.getTime()>Date.now()||event.slot==null||!Number.isSafeInteger(event.slot)||event.slot<0||
     event.tokenAfter==null||!Number.isFinite(event.tokenAfter)||event.tokenAfter<0||
     (event.side!=="buy"&&event.side!=="sell"))return false;
  const rows=asRows(await db.execute(sql`UPDATE tokens SET sniper_still_holding=${event.tokenAfter>0},
    sniper_holding_observed_at=${event.blockTime},sniper_holding_slot=${event.slot},sniper_holding_signature=${event.signature}
    WHERE mint=${event.mint} AND sniper_wallet=${event.wallet}
    AND (sniper_holding_slot IS NULL OR sniper_holding_slot<${event.slot})
    AND (sniper_holding_observed_at IS NULL OR sniper_holding_observed_at<=${event.blockTime})
    RETURNING mint`));
  return rows.length>0;
}

export async function getRawEvent(db: AppDb, signature: string) {
  const rows = await db.select().from(rawEvents).where(eq(rawEvents.signature, signature)).limit(1);
  return rows[0] ?? null;
}

export async function enqueueJob(
  db: AppDb,
  type: string,
  payload: Record<string, unknown>,
  runAfter: Date,
): Promise<void> {
  await db.insert(pipelineJobs).values({ type, payload, runAfter, status: "pending", attempts: 0 }).onConflictDoNothing();
}

export async function hasOpenMintJob(db: AppDb, type: string, mint: string): Promise<boolean> {
  const result = await db.execute(sql`SELECT 1 FROM pipeline_jobs
    WHERE type = ${type}
      AND payload->>'mint' = ${mint}
      AND status IN ('pending', 'running')
    LIMIT 1`);
  return asRows(result).length > 0;
}

export async function latestMintJobCreatedAt(db: AppDb, type: string, mint: string): Promise<Date | null> {
  const result = await db.execute(sql`SELECT max(created_at) AS at FROM pipeline_jobs
    WHERE type = ${type} AND payload->>'mint' = ${mint}`);
  return asDate(asRows<{ at: string | Date | null }>(result)[0]?.at);
}

/** Enqueue a mint job unless one of the same type is already pending or running. */
export async function enqueueMintJobIfAbsent(
  db: AppDb,
  type: string,
  mint: string,
  runAfter = new Date(),
): Promise<boolean> {
  if (await hasOpenMintJob(db, type, mint)) return false;
  await enqueueJob(db, type, { mint }, runAfter);
  return true;
}

/** Prompt recheck after a wallet trade, collapsed to one job per mint per 90s. */
export async function enqueueTradeRecheck(db: AppDb, mint: string, now = new Date()): Promise<boolean> {
  if (await hasOpenMintJob(db, "recheck_trade", mint)) return false;
  const latest = await latestMintJobCreatedAt(db, "recheck_trade", mint);
  if (latest && now.getTime() - latest.getTime() < TRADE_RECHECK_DEDUPE_MS) return false;
  await enqueueJob(db, "recheck_trade", { mint }, now);
  return true;
}

/** Safety net: un-enriched `seen` tokens with no in-flight enrich_t0 job. */
export async function rescueStuckSeenTokens(db: AppDb, limit = 40): Promise<number> {
  const result = await db.execute(sql`SELECT t.mint FROM tokens t
    WHERE t.status = 'seen'
      AND t.last_checked_at IS NULL
      AND NOT t.sniper_hold
      AND NOT EXISTS (
        SELECT 1 FROM pipeline_jobs j
        WHERE j.type = 'enrich_t0'
          AND j.payload->>'mint' = t.mint
          AND j.status IN ('pending', 'running')
      )
    ORDER BY t.first_seen_at ASC NULLS FIRST, t.mint ASC
    LIMIT ${limit}`);
  let queued = 0;
  for (const row of asRows<{ mint: string }>(result)) {
    if (!row.mint) continue;
    await enqueueJob(db, "enrich_t0", { mint: row.mint }, new Date());
    queued += 1;
  }
  return queued;
}

export type ClaimedJob = {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
};

// Use the same ordering for selection, inverse T60 displacement, and dispatch.
// Classify by creation time so retry delays cannot turn old jobs into new arrivals.
function parseOrder(backlogFirst: boolean, reverse = false) {
  const dir = reverse ? "DESC" : "ASC";
  const old = "type='parse_rpc' AND created_at <= now() - interval '15 minutes'";
  return sql.raw(`
    CASE WHEN ${old} THEN ${backlogFirst ? 0 : 2} ELSE 1 END ${dir},
    CASE WHEN NOT (${old}) AND type='parse_rpc' AND payload->>'pollTier'='primary' THEN 0 ELSE 1 END ${dir},
    CASE WHEN ${old} THEN extract(epoch from created_at) ELSE 0 END ${dir},
    CASE WHEN type='parse_rpc' THEN -extract(epoch from created_at) ELSE 0 END ${dir},
    run_after ${dir}, id ${dir}`);
}

export async function claimJobs(db: AppDb, limit: number, types?: readonly string[], backlogFirst = false): Promise<ClaimedJob[]> {
  if (types?.length === 0) return [];
  const typeFilter = types ? sql`AND j.type IN (${sql.join(types.map(type => sql`${type}`), sql`, `)})` : sql``;
  const permitOverdueT60 = !types || types.includes("recheck_t60");
  // Preserve the baseline order and urgent/multi work. A full normal batch may
  // exchange one lowest-priority non-multi parse slot for the oldest overdue T60.
  // Both selections are locked in the same statement; no work is dropped.
  const result = await db.execute(sql`WITH baseline AS MATERIALIZED (
    SELECT j.id,j.type,j.payload,j.run_after,j.created_at,
      EXISTS (SELECT 1 FROM multi_intel mi WHERE mi.mint=j.payload->>'mint' AND mi.wallet_count>=2) AS multi
    FROM pipeline_jobs j WHERE j.status='pending' AND j.run_after<=now() ${typeFilter}
    ORDER BY multi DESC, ${sql.raw(JOB_PRIORITY_SQL)},
      ${parseOrder(backlogFirst)}
    LIMIT ${limit} FOR UPDATE OF j SKIP LOCKED
  ), displaced AS MATERIALIZED (
    SELECT id FROM baseline WHERE type IN ('parse','parse_rpc') AND NOT multi
      AND ${permitOverdueT60} AND ${limit}>=12 AND (SELECT count(*) FROM baseline)=${limit}
      AND NOT EXISTS (SELECT 1 FROM baseline WHERE type='recheck_t60' AND run_after<now()-interval '30 minutes')
    ORDER BY ${parseOrder(backlogFirst, true)}
    LIMIT 1
  ), overdue AS MATERIALIZED (
    SELECT j.id FROM pipeline_jobs j
    WHERE j.status='pending' AND j.type='recheck_t60' AND j.run_after<now()-interval '30 minutes'
      AND EXISTS (SELECT 1 FROM displaced) AND NOT EXISTS (SELECT 1 FROM baseline b WHERE b.id=j.id)
    ORDER BY j.run_after,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
  ), cte AS (
    SELECT id FROM baseline WHERE NOT (id IN (SELECT id FROM displaced) AND EXISTS (SELECT 1 FROM overdue))
    UNION ALL SELECT id FROM overdue
  ), claimed AS (
    UPDATE pipeline_jobs AS job SET status='running', attempts=job.attempts+1, locked_at=now()
    FROM cte WHERE job.id=cte.id RETURNING job.id,job.type,job.payload,job.attempts,job.run_after,job.created_at
  )
  SELECT id,type,payload,attempts FROM claimed j
  ORDER BY (EXISTS (SELECT 1 FROM multi_intel mi WHERE mi.mint=j.payload->>'mint' AND mi.wallet_count>=2)) DESC,
    ${sql.raw(JOB_PRIORITY_SQL)},
    ${parseOrder(backlogFirst)}`);
  return asRows<{ id: number | string; type: string; payload: Record<string, unknown>; attempts: number }>(result).map(
    (row) => ({
      id: Number(row.id),
      type: row.type,
      payload: row.payload ?? {},
      attempts: Number(row.attempts),
    }),
  );
}

export async function finishJob(db: AppDb, id: number): Promise<void> {
  await db
    .update(pipelineJobs)
    .set({ status: "done", lockedAt: null, lastError: null })
    .where(eq(pipelineJobs.id, id));
}

export async function releaseJob(db: AppDb, id: number): Promise<void> {
  await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'pending', attempts = GREATEST(attempts - 1, 0), locked_at = NULL
    WHERE id = ${id} AND status = 'running'`);
}

export async function deferJob(db: AppDb, id: number, retryAt: Date): Promise<void> {
  const retryIso = retryAt.toISOString();
  await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'pending',
        attempts = GREATEST(attempts - 1, 0),
        locked_at = NULL,
        run_after = ${retryIso}::timestamptz,
        last_error = NULL
    WHERE id = ${id} AND status = 'running'`);
}

export async function failJob(db: AppDb, id: number, _attempts: number, message: string, retryAt: Date | null): Promise<void> {
  if (!retryAt) {
    await db
      .update(pipelineJobs)
      .set({ status: "failed", lastError: message.slice(0, 500), lockedAt: null })
      .where(eq(pipelineJobs.id, id));
    return;
  }
  await db
    .update(pipelineJobs)
    .set({ status: "pending", runAfter: retryAt, lastError: message.slice(0, 500), lockedAt: null })
    .where(eq(pipelineJobs.id, id));
}

export async function sweepStaleJobs(db: AppDb): Promise<void> {
  await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'pending', locked_at = NULL
    WHERE status = 'running' AND locked_at < now() - interval '2 minutes'`);
}

export async function enabledWallets(db: AppDb, limit: number, only?: string[]) {
  if (only && !only.length) return [];
  const filter = only ? sql`AND address IN (${sql.join(only.map((a) => sql`${a}`), sql`, `)})` : sql`AND (poll_tier='primary' OR resume_before IS NOT NULL OR last_polled_at IS NULL OR last_polled_at<=now()-${SECONDARY_POLL_MINUTES}*interval '1 minute')`;
  const result = await db.execute(sql`SELECT address,label,last_signature,resume_before,poll_tier,poll_head_signature
    FROM wallets WHERE enabled=true AND poll_tier IN ('primary','secondary') ${filter}
    ORDER BY CASE WHEN poll_tier='primary' THEN 0 ELSE 1 END,last_polled_at ASC NULLS FIRST,address LIMIT ${limit}`);
  return asRows<{ address:string;label:string;last_signature:string|null;resume_before:string|null;poll_tier?:PollTier;poll_head_signature?:string|null }>(result);
}

/** Commit the checkpoint only after durable raw+job writes; preserve the pinned head on errors. */
export async function markWalletPolled(db:AppDb,address:string,signature:string|null,resumeBefore:string|null=null,throttled=false,resumeHead?:string|null):Promise<void>{
  await db.execute(sql`UPDATE wallets SET last_polled_at=now(),resume_before=${resumeBefore},
    last_signature=COALESCE(${signature},last_signature),
    poll_head_signature=CASE WHEN ${resumeHead!==undefined} THEN ${resumeHead??null} ELSE poll_head_signature END,
    throttle_count=COALESCE(throttle_count,0)+CASE WHEN ${throttled} THEN 1 ELSE 0 END,
    last_throttled_at=CASE WHEN ${throttled} THEN now() ELSE last_throttled_at END
    WHERE address=${address}`);
}

export async function countPendingParseRpc(db: AppDb): Promise<number> {
  const result = await db.execute(sql`SELECT count(*)::int AS n FROM pipeline_jobs
    WHERE type = 'parse_rpc' AND status = 'pending'`);
  return asNumber(asRows<{ n: unknown }>(result)[0]?.n) ?? 0;
}

export async function dropStaleParseRpc(db: AppDb, olderThanMinutes = 30): Promise<number> {
  // Only drop jobs that were actually attempted. A 30-minute pending job with 0
  // attempts means the drain never reached it (hung cron / lease). Failing those
  // silently leaves raw_events as side=unknown and Multi Intel misses buys.
  const result = await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'failed', last_error = 'stale_parse_rpc', locked_at = NULL
    WHERE type = 'parse_rpc' AND status = 'pending' AND attempts > 0
      AND created_at < now() - (${olderThanMinutes} * interval '1 minute')
    RETURNING id`);
  return asRows(result).length;
}

export async function requeueStaleParseRpc(db: AppDb, limit = 40): Promise<number> {
  const result = await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'pending', last_error = NULL, locked_at = NULL, attempts = 0, run_after = now()
    WHERE id IN (
      SELECT id FROM pipeline_jobs
      WHERE type = 'parse_rpc' AND status = 'failed' AND last_error = 'stale_parse_rpc'
      ORDER BY created_at ASC
      LIMIT ${limit}
    )
    RETURNING id`);
  return asRows(result).length;
}

export async function countProviderCalls(db: AppDb, provider: string, since: Date): Promise<number> {
  const ageMs = Math.max(0, Math.round(Date.now() - since.getTime()));
  const result = await db.execute(sql`SELECT count(*)::int AS n FROM provider_calls
    WHERE provider = ${provider}
      AND created_at >= now() - (${ageMs} * interval '1 millisecond')`);
  return asNumber(asRows<{ n: unknown }>(result)[0]?.n) ?? 0;
}

export async function countPendingJobs(db: AppDb): Promise<number> {
  const result = await db.execute(sql`SELECT count(*)::int AS n FROM pipeline_jobs WHERE status = 'pending'`);
  return asNumber(asRows<{ n: unknown }>(result)[0]?.n) ?? 0;
}

export async function countGateCalls(db: AppDb, gate: string, since: Date): Promise<number> {
  const ageMs = Math.max(0, Math.round(Date.now() - since.getTime()));
  const result =
    gate === "helius"
      ? await db.execute(sql`SELECT count(*)::int AS n FROM provider_calls
          WHERE provider IN ('helius', 'rpc')
            AND created_at >= now() - (${ageMs} * interval '1 millisecond')`)
      : await db.execute(sql`SELECT count(*)::int AS n FROM provider_calls
          WHERE provider = ${gate}
            AND created_at >= now() - (${ageMs} * interval '1 millisecond')`);
  const value=asRows<{n:unknown}>(result)[0]?.n;
  const count=typeof value==="number"?value:typeof value==="string"&&/^\d+$/.test(value.trim())?Number(value):NaN;
  if(!Number.isSafeInteger(count)||count<0)throw new Error("Provider gate count unavailable");
  return count;
}

export async function reserveProviderSlot(
  db: AppDb,
  provider: string,
  gapMs: number,
  maxWaitMs: number,
): Promise<{ ok: true; waitMs: number } | { ok: false; retryAfterMs: number; reason: "pace" | "http" }> {
  await db.execute(sql`INSERT INTO provider_slots (provider, next_at)
    VALUES (${provider}, now())
    ON CONFLICT (provider) DO NOTHING`);
  const updated = await db.execute(sql`UPDATE provider_slots AS slot
    SET next_at = GREATEST(slot.next_at, now()) + (${gapMs} * interval '1 millisecond')
    WHERE slot.provider = ${provider}
      AND (slot.backoff_until IS NULL OR slot.backoff_until <= now())
      AND GREATEST(slot.next_at, now()) <= now() + (${maxWaitMs} * interval '1 millisecond')
    RETURNING EXTRACT(EPOCH FROM (next_at - (${gapMs} * interval '1 millisecond') - now())) * 1000 AS wait_ms`);
  const wait = asNumber(asRows<{ wait_ms: unknown }>(updated)[0]?.wait_ms);
  if (wait != null) return { ok: true, waitMs: Math.max(0, wait) };
  const state = await db.execute(sql`SELECT
      EXTRACT(EPOCH FROM (backoff_until - now())) * 1000 AS backoff_ms,
      EXTRACT(EPOCH FROM (next_at - now())) * 1000 AS wait_ms
    FROM provider_slots WHERE provider = ${provider}`);
  const row = asRows<{ backoff_ms: unknown; wait_ms: unknown }>(state)[0];
  const backoff = asNumber(row?.backoff_ms) ?? 0;
  if (backoff > 0) return { ok: false, retryAfterMs: backoff, reason: "http" };
  return { ok: false, retryAfterMs: Math.max(asNumber(row?.wait_ms) ?? maxWaitMs, 1_000), reason: "pace" };
}

export async function noteProviderBackoff(db: AppDb, provider: string, waitMs: number): Promise<void> {
  await db.execute(sql`INSERT INTO provider_slots (provider, next_at, backoff_until)
    VALUES (
      ${provider},
      now() + (${waitMs} * interval '1 millisecond'),
      now() + (${waitMs} * interval '1 millisecond')
    )
    ON CONFLICT (provider) DO UPDATE SET
      backoff_until = GREATEST(COALESCE(provider_slots.backoff_until, now()), EXCLUDED.backoff_until),
      next_at = GREATEST(provider_slots.next_at, EXCLUDED.next_at)`);
}

export async function tryDrainLease(db: AppDb, holder: string): Promise<boolean> {
  await db.execute(sql`INSERT INTO pipeline_lock (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  const result = await db.execute(sql`UPDATE pipeline_lock
    SET holder = ${holder}, locked_at = now()
    WHERE id = 1
      AND (
        holder IS NULL
        OR locked_at IS NULL
        OR locked_at < now() - interval '150 seconds'
      )
    RETURNING holder`);
  return asRows<{ holder: string }>(result)[0]?.holder === holder;
}

export async function releaseDrainLease(db: AppDb, holder: string): Promise<void> {
  await db.execute(sql`UPDATE pipeline_lock
    SET holder = NULL, locked_at = NULL
    WHERE id = 1 AND holder = ${holder}`);
}

export async function requeueVersionedParseFailures(db: AppDb): Promise<number> {
  const result = await db.execute(sql`UPDATE pipeline_jobs
    SET status = 'pending', attempts = 0, run_after = now(), locked_at = NULL, last_error = NULL
    WHERE type IN ('parse', 'parse_rpc')
      AND status = 'failed'
      AND (
        COALESCE(last_error, '') ILIKE '%maxSupportedTransactionVersion%'
        OR COALESCE(last_error, '') ILIKE '%transaction version%'
      )
    RETURNING id`);
  return asRows(result).length;
}

export async function backfillOrphanMints(db: AppDb, limit = 40): Promise<number> {
  const result = await db.execute(sql`SELECT DISTINCT ON (event.mint)
      event.mint, event.signature, event.wallet, event.side, event.sol_delta,
      event.block_time, event.ingested_at, event.programs
    FROM raw_events event
    WHERE event.mint IS NOT NULL
      AND event.err = false
      AND event.side IN ('buy', 'sell')
      AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.mint = event.mint)
    ORDER BY event.mint, CASE WHEN event.side = 'buy' THEN 0 ELSE 1 END, event.block_time ASC NULLS LAST
    LIMIT ${limit}`);
  let created = 0;
  for (const row of asRows<{
    mint: string;
    signature: string;
    wallet: string;
    side: string;
    sol_delta: unknown;
    block_time: unknown;
    ingested_at: unknown;
    programs: string[] | null;
  }>(result)) {
    if (!row.mint || isQuoteMint(row.mint)) continue;
    const plan = planDiscovery(row.mint);
    if (plan.action === "ignore") continue;
    const seenAt = asDate(row.block_time) ?? asDate(row.ingested_at) ?? new Date();
    const isBuy = row.side === "buy";
    const spent = asNumber(row.sol_delta);
    const venue = venueFromPrograms(Array.isArray(row.programs) ? row.programs : []);
    const inserted = await insertTokenIfNew(db, {
      mint: row.mint,
      status: plan.action === "reject" ? "rejected_junk" : "seen",
      archiveReason: plan.action === "reject" ? plan.reason : null,
      score: plan.action === "reject" ? 0 : 50,
      firstSeenAt: seenAt,
      sniperBuyTx: isBuy ? row.signature : null,
      sniperBuyAt: isBuy ? seenAt : null,
      sniperBuySol: isBuy && spent != null && spent < 0 ? Math.abs(spent) : null,
      sniperWallet: row.wallet,
      venue: venue.venue,
      graduated: venue.graduated,
    });
    if (!inserted) continue;
    created += 1;
    if (plan.action === "track") {
      // Sniper hold lane: tokens first pushed by a sniper_source wallet wait unscored until promoted.
      const { holdIfSniperOnly } = await import("@/lib/sniper-hold");
      if (await holdIfSniperOnly(db, row.mint, row.wallet).catch(() => false)) continue;
      await enqueueMintJobIfAbsent(db, "enrich_t0", row.mint);
    }
  }
  return created;
}

export async function unknownEventCounts(db: AppDb, mints: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (mints.length === 0) return counts;
  const result = await db.execute(sql`SELECT mint, count(*)::int AS n
    FROM raw_events
    WHERE side = 'unknown' AND mint IN (${sql.join(mints.map((mint) => sql`${mint}`), sql`, `)})
    GROUP BY mint`);
  for (const row of asRows<{ mint: string; n: unknown }>(result)) {
    counts.set(row.mint, asNumber(row.n) ?? 0);
  }
  return counts;
}

export async function markPipelineRun(db: AppDb, route: string, phase: "start" | "finish"): Promise<void> {
  if (phase === "start") {
    await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
      VALUES (${route}, now(), NULL)
      ON CONFLICT (route) DO UPDATE SET started_at = now()`);
    return;
  }
  await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES (${route}, now(), now())
    ON CONFLICT (route) DO UPDATE SET finished_at = now()`);
}

export async function pendingCountsByType(db: AppDb): Promise<Record<string, number>> {
  const result = await db.execute(sql`SELECT type, count(*)::int AS n
    FROM pipeline_jobs WHERE status = 'pending' GROUP BY type`);
  const counts: Record<string, number> = {};
  for (const row of asRows<{ type: string; n: unknown }>(result)) counts[row.type] = asNumber(row.n) ?? 0;
  return counts;
}

export async function recordProviderCall(db: AppDb, provider: string, status: number): Promise<void> {
  await db.insert(providerCalls).values({ provider, status });
}

export async function readCacheEntry<T>(db: AppDb, key: string, ttlMs: number): Promise<{ payload: T; fetchedAt: number } | null> {
  const result = await db.execute(sql`SELECT payload, fetched_at FROM market_cache WHERE cache_key = ${key}`);
  const row = asRows<{ payload: T; fetched_at: string | Date }>(result)[0];
  if (!row) return null;
  const fetchedAt = asDate(row.fetched_at)?.getTime();
  const age = fetchedAt == null ? Infinity : Date.now() - fetchedAt;
  if (fetchedAt == null || !Number.isFinite(age) || age < 0 || age > ttlMs) return null;
  return { payload: row.payload, fetchedAt };
}

export async function readCache<T>(db: AppDb, key: string, ttlMs: number): Promise<T | null> {
  return (await readCacheEntry<T>(db, key, ttlMs))?.payload ?? null;
}

export async function writeCache(db: AppDb, key: string, payload: unknown): Promise<number | null> {
  const rows = asRows<{fetched_at: Date|string}>(await db.execute(sql`INSERT INTO market_cache (cache_key, payload, fetched_at)
    VALUES (${key}, ${JSON.stringify(payload)}::jsonb, clock_timestamp())
    ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = EXCLUDED.fetched_at
    RETURNING fetched_at`));
  return asDate(rows[0]?.fetched_at)?.getTime() ?? null;
}

/** Rank the complete selected book before limiting; latest-view pagination cannot hide leaders. */
export async function topTokensByStatus(db: AppDb, status: string, rank: "gain" | "volume"): Promise<TokenRecord[]> {
  const metric = rank === "gain" ? tokens.gainPct : tokens.lastVolH1;
  const rows = await db.select().from(tokens)
    .where(and(eq(tokens.status, status), sql`${metric} > 0`))
    .orderBy(desc(metric), asc(tokens.mint)).limit(10);
  return rows.map(row => mapToken(row));
}

export async function listTokensByStatus(db: AppDb, status: string, limit: number, latest = false): Promise<TokenRecord[]> {
  if (latest) {
    const rows = await db.select().from(tokens).where(eq(tokens.status, status))
      .orderBy(sql`first_seen_at DESC NULLS LAST`, asc(tokens.mint)).limit(limit);
    return rows.map((row) => mapToken(row));
  }
  if (status === "candidate") {
    const rows = await db
      .select()
      .from(tokens)
      .where(eq(tokens.status, status))
      .orderBy(
        sql`CASE WHEN cap_regime = 'extended' THEN 1 ELSE 0 END`,
        sql`confidence DESC NULLS LAST`,
        desc(tokens.score),
        sql`first_alert_at ASC NULLS LAST`,
      )
      .limit(limit);
    return rows.map((row) => mapToken(row)).sort(compareCandidates);
  }
  const order =
    status === "watching"
      ? [desc(tokens.score), desc(tokens.gainPct), asc(tokens.entryAt)]
      : status === "archived"
        ? [desc(tokens.archivedAt)]
        : [desc(tokens.firstSeenAt)];
  const rows = await db.select().from(tokens).where(eq(tokens.status, status)).orderBy(...order).limit(limit);
  return rows.map((row) => mapToken(row));
}

export async function searchTokens(db: AppDb, like: string, limit = 50): Promise<TokenRecord[]> {
  const result = await db.execute(sql`SELECT * FROM tokens
    WHERE mint ILIKE ${like} ESCAPE '\\'
      OR COALESCE(symbol, '') ILIKE ${like} ESCAPE '\\'
      OR COALESCE(name, '') ILIKE ${like} ESCAPE '\\'
      OR COALESCE(sniper_wallet, '') ILIKE ${like} ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM raw_events event
        WHERE event.mint = tokens.mint AND event.wallet ILIKE ${like} ESCAPE '\\'
      )
    ORDER BY score DESC NULLS LAST, first_seen_at DESC NULLS LAST
    LIMIT ${limit}`);
  return asRows<Record<string, unknown>>(result).map((row) => mapToken(row));
}

export async function searchWallets(db: AppDb, like: string) {
  const result = await db.execute(sql`SELECT address, label, enabled FROM wallets
    WHERE address ILIKE ${like} ESCAPE '\\' OR label ILIKE ${like} ESCAPE '\\'
    LIMIT 10`);
  return asRows<{ address: string; label: string; enabled: boolean }>(result);
}

export async function recentBuys(db: AppDb, limit: number) {
  const result = await db.execute(sql`SELECT
      event.signature, event.wallet, wallet.label AS wallet_label, event.mint, token.symbol,
      token.name, token.image_url, token.venue, token.status, event.side, event.sol_delta, event.token_delta,
      event.block_time, event.ingested_at, event.err, event.programs,
      token.entry_at, token.entry_price_usd, token.entry_mcap_usd, token.last_price_usd, token.last_mcap_usd
    FROM raw_events event
    LEFT JOIN wallets wallet ON wallet.address = event.wallet
    LEFT JOIN tokens token ON token.mint = event.mint
    WHERE event.side = 'buy' AND event.err = false
    ORDER BY COALESCE(event.block_time, event.ingested_at) DESC
    LIMIT ${limit}`);
  return asRows<Record<string, unknown>>(result);
}

export async function walletRows(db: AppDb) {
  const result = await db.execute(sql`SELECT
      wallet.address, wallet.label, wallet.enabled, wallet.created_at, wallet.last_ingest_at, wallet.last_polled_at, wallet.last_signature,
      wallet.throttle_count, wallet.last_throttled_at,
      (SELECT count(*)::int FROM raw_events event
        WHERE event.wallet = wallet.address AND event.ingested_at > now() - interval '24 hours') AS events_24h,
      (SELECT count(*)::int FROM raw_events event
        WHERE event.wallet = wallet.address AND event.ingested_at > now() - interval '1 hour') AS events_1h
    FROM wallets wallet
    ORDER BY wallet.created_at ASC`);
  return asRows<Record<string, unknown>>(result);
}

/** Check age is a monitoring proxy, not proof of upstream quote freshness. */
export async function watchingFreshness(db: AppDb) {
  const result = await db.execute(sql`SELECT
    count(*)::int AS total,
    (count(*) FILTER (WHERE last_checked_at IS NULL))::int AS never_checked,
    (count(*) FILTER (WHERE last_checked_at IS NULL OR last_checked_at < now() - interval '30 minutes'))::int AS stale_30m,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - last_checked_at)) AS p50_age_seconds,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM now() - last_checked_at)) AS p95_age_seconds
    FROM tokens WHERE status = 'watching'`);
  const row = asRows<Record<string, unknown>>(result)[0];
  return {
    total: asNumber(row?.total) ?? 0,
    neverChecked: asNumber(row?.never_checked) ?? 0,
    stale30m: asNumber(row?.stale_30m) ?? 0,
    p50CheckAgeSeconds: asNumber(row?.p50_age_seconds),
    p95CheckAgeSeconds: asNumber(row?.p95_age_seconds),
  };
}

/** A rank-market jump is only a scheduling hint; a direct quote and the existing
 * safety/lock gates still decide whether anything qualifies. Reuse existing slots. */
export async function momentumRecheckMints(db: AppDb, limit: number): Promise<string[]> {
  if(limit<=0)return [];
  const result=await db.execute(sql`SELECT t.mint FROM tokens t
    WHERE t.status IN ('watching','candidate') AND t.confidence BETWEEN 70 AND 79
      AND t.first_seen_at BETWEEN now()-interval '24 hours' AND now()
      AND NOT t.sniper_hold
      AND NOT EXISTS(SELECT 1 FROM conf80_locks c WHERE c.mint=t.mint)
      AND (t.last_checked_at IS NULL OR t.last_checked_at<now()-interval '5 minutes')
      AND t.gmgn_at BETWEEN now()-interval '12 minutes' AND now()
      AND t.gmgn->>'src' IN ('rank','info','watch')
      AND CASE WHEN jsonb_typeof(t.gmgn->'at')='number' THEN (t.gmgn->>'at')::numeric BETWEEN extract(epoch FROM now()-interval '12 minutes')*1000 AND extract(epoch FROM now())*1000 ELSE false END
      AND CASE WHEN jsonb_typeof(t.gmgn->'mcapUsd')='number' THEN (t.gmgn->>'mcapUsd')::numeric BETWEEN 11000 AND 15000000 ELSE false END
      AND CASE WHEN jsonb_typeof(t.gmgn->'liqUsd')='number' THEN (t.gmgn->>'liqUsd')::numeric>=8500 ELSE false END
      AND CASE WHEN jsonb_typeof(t.gmgn->'momentum')='number' THEN (t.gmgn->>'momentum')::numeric>=75 ELSE false END
      AND EXISTS(SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet AND w.enabled
        WHERE r.mint=t.mint AND r.side='buy' AND NOT COALESCE(r.err,false))
    ORDER BY t.last_checked_at ASC NULLS FIRST,t.confidence DESC,t.mint LIMIT ${limit}`);
  return asRows<{mint:string}>(result).map(r=>r.mint);
}

/** Preserve the original number of requests; use at most six near-lock slots. */
export async function prioritizeMomentumRechecks(db:AppDb,base:string[]):Promise<string[]>{
  if(base.length<5)return base;
  const slots=Math.min(6,Math.floor(base.length*.2));
  const [early,graduated]=await Promise.all([momentumRecheckMints(db,slots).catch(()=>[]),graduationRecheckMints(db,Math.min(3,slots)).catch(()=>[])]);
  // Reserve migration slots within, never in addition to, the existing priority budget.
  const reserved=Math.min(graduated.length,Math.floor(slots/2));
  const chosen=[...new Set([...early.slice(0,slots-reserved),...graduated,...early])].slice(0,slots);
  return [...new Set([...chosen,...base])].slice(0,base.length);
}

/** Conf80-ready tokens first, then stalest watching tokens (gain refresh order). */
export async function gainRefreshMints(db: AppDb, limit: number): Promise<string[]> {
  // Reserve most of the existing budget for active markets; a fair oldest-first
  // tail still checks poorly priced / quiet tokens and detects recoveries.
  const result = await db.execute(sql`WITH due AS MATERIALIZED (
    SELECT t.mint,t.last_checked_at,t.score,(r.mint IS NOT NULL) ready,
      (m.mint IS NOT NULL) multi, (t.last_mcap_usd>=5000 OR t.last_mcap_usd IS NULL) active
    FROM tokens t
    LEFT JOIN conf80_ready r ON r.mint = t.mint AND r.locked_at IS NULL AND r.passing
    LEFT JOIN multi_intel m ON m.mint = t.mint AND m.wallet_count >= 2
    WHERE t.status = 'watching' OR r.mint IS NOT NULL OR (m.mint IS NOT NULL AND t.status = 'candidate')
  ), hot AS MATERIALIZED (
    SELECT * FROM due WHERE ready OR active
    ORDER BY multi DESC,ready DESC,last_checked_at ASC NULLS FIRST,score DESC,mint
    LIMIT ${Math.max(0,Math.ceil(limit*.8))}
  ), tail AS (
    SELECT * FROM due d WHERE NOT EXISTS(SELECT 1 FROM hot h WHERE h.mint=d.mint)
    ORDER BY last_checked_at ASC NULLS FIRST,score DESC,mint
    LIMIT greatest(0,${limit}-(SELECT count(*) FROM hot))
  )
  SELECT mint FROM hot UNION ALL SELECT mint FROM tail`);
  return prioritizeMomentumRechecks(db,asRows<{ mint: string }>(result).map((row) => row.mint));
}

export async function archiveCandidates(db: AppDb, limit: number): Promise<string[]> {
  const result = await db.execute(sql`SELECT mint FROM tokens
    WHERE status IN ('watching', 'candidate')
      AND (last_checked_at IS NULL OR last_checked_at < now() - interval '20 minutes')
    ORDER BY last_checked_at ASC NULLS FIRST
    LIMIT ${limit}`);
  return asRows<{ mint: string }>(result).map((row) => row.mint);
}

export async function reviveCandidates(db: AppDb, limit: number): Promise<string[]> {
  const result = await db.execute(sql`SELECT mint FROM tokens
    WHERE status = 'archived'
      AND (archived_at IS NULL OR archived_at > now() - interval '14 days')
      -- Historical imports are available for research. Real wallet events can still trigger trade rechecks.
      AND archive_reason IS DISTINCT FROM 'Keel historical import 2026-12-18'
      AND (archive_reason IS DISTINCT FROM 'quiet_sub5k_24h'
        OR greatest(last_checked_at,archived_at)<now()-interval '24 hours'
        OR EXISTS(SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet AND w.enabled
          WHERE r.mint=tokens.mint AND r.side='buy' AND NOT r.err
           AND greatest(r.block_time,r.ingested_at)>tokens.archived_at))
      AND (archive_reason IS DISTINCT FROM 'transfer_only'
        OR EXISTS (SELECT 1 FROM raw_events r WHERE r.mint = tokens.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false)))
    ORDER BY last_checked_at ASC NULLS FIRST
    LIMIT ${limit}`);
  return asRows<{ mint: string }>(result).map((row) => row.mint);
}

export async function pruneStorage(db: AppDb): Promise<void> {
  // Raw discovery evidence is retained for review/export; do not silently delete it.
  await db.execute(sql`DELETE FROM provider_calls WHERE created_at < now() - interval '2 days'`);
  await db.execute(sql`DELETE FROM market_cache WHERE fetched_at < now() - interval '1 day'`);
  await db.execute(sql`DELETE FROM pipeline_jobs
    WHERE status IN ('done', 'failed') AND created_at < now() - interval '3 days'`);
}

const BREAKDOWN_SUM = `(
  COALESCE((score_breakdown->>'base')::float, 0)
  + COALESCE((score_breakdown->>'liquidity')::float, 0)
  + COALESCE((score_breakdown->>'volume')::float, 0)
  + COALESCE((score_breakdown->>'buyPressure')::float, 0)
  + COALESCE((score_breakdown->>'holders')::float, 0)
  + COALESCE((score_breakdown->>'authorities')::float, 0)
  + COALESCE((score_breakdown->>'rugcheck')::float, 0)
  + COALESCE((score_breakdown->>'age')::float, 0)
  + COALESCE((score_breakdown->>'venue')::float, 0)
  + COALESCE((score_breakdown->>'drawdown')::float, 0)
  + COALESCE((score_breakdown->>'postEntry')::float, 0)
)`;

export async function dataQualityCounts(db: AppDb) {
  const result = await db.execute(sql.raw(`SELECT
      (count(*) FILTER (WHERE pair_count IS NULL OR pair_count <= 0))::int AS no_dex_pair,
      (count(*) FILTER (WHERE last_mcap_usd IS NULL))::int AS no_mcap,
      (count(*) FILTER (WHERE last_liq_usd IS NULL))::int AS no_liquidity,
      (count(*) FILTER (WHERE top_holder_pct IS NULL))::int AS no_holders,
      (count(*) FILTER (WHERE rugcheck_normalised IS NULL))::int AS no_rugcheck,
      (count(*) FILTER (WHERE mint_revoked IS NULL AND freeze_revoked IS NULL))::int AS no_authorities,
      (count(*) FILTER (WHERE sniper_buy_tx IS NULL OR btrim(sniper_buy_tx) = ''))::int AS parse_failed,
      (count(*) FILTER (WHERE entry_at IS NULL))::int AS no_entry,
      (count(*) FILTER (WHERE first_alert_at IS NULL))::int AS no_first_alert,
      (count(*) FILTER (WHERE last_checked_at IS NULL OR last_checked_at < now() - interval '30 minutes'))::int AS stale_market_data,
      (count(*) FILTER (WHERE socials IS NULL OR (
        COALESCE(socials->>'website', '') = ''
        AND COALESCE(socials->>'twitter', '') = ''
        AND COALESCE(socials->>'telegram', '') = ''
      )))::int AS no_socials,
      (count(*) FILTER (WHERE image_url IS NULL OR btrim(image_url) = ''))::int AS no_image,
      (count(*) FILTER (WHERE score_breakdown IS NOT NULL AND (
        (top_holder_pct IS NULL AND COALESCE((score_breakdown->>'holders')::float, -1) = 5)
        OR (mint_revoked IS NULL AND freeze_revoked IS NULL AND COALESCE((score_breakdown->>'authorities')::float, -1) = 5)
        OR (rugcheck_normalised IS NULL AND COALESCE((score_breakdown->>'rugcheck')::float, -1) = 4)
      )))::int AS safety_unknown_scored_neutral,
      (count(*) FILTER (WHERE entry_at IS NOT NULL AND first_seen_at IS NOT NULL AND entry_at > first_seen_at + interval '15 minutes'))::int AS late_entry,
      (count(*) FILTER (WHERE score_breakdown IS NOT NULL AND ${BREAKDOWN_SUM} >= 100))::int AS score_capped,
      (count(*) FILTER (WHERE promotion_hits IS NOT NULL AND (
        SELECT array_agg(DISTINCT btrim(part) ORDER BY btrim(part))
        FROM unnest(string_to_array(promotion_hits, ',')) AS part
        WHERE btrim(part) <> ''
      ) = ARRAY['alive', 'liq']::text[]))::int AS weak_watch_promotion,
      (count(*) FILTER (WHERE last_mcap_usd > 5000000))::int AS cap_above_low_cap_band,
      (count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM raw_events event WHERE event.mint = tokens.mint AND event.side = 'unknown'
      )))::int AS parse_gap
    FROM tokens`));
  return asRows<Record<string, unknown>>(result)[0] ?? {};
}

export async function pipelineStats(db: AppDb) {
  const [depthsRes, tokenCounts, usage, throttles, ingest, runs, quality] = await Promise.all([
    db.execute(sql`SELECT type, status, count(*)::int AS n FROM pipeline_jobs GROUP BY type, status`),
    db.execute(sql`SELECT status, count(*)::int AS n FROM tokens GROUP BY status`),
    db.execute(sql`SELECT provider, count(*)::int AS n FROM provider_calls
      WHERE created_at >= now() - interval '1 minute' GROUP BY provider`),
    db.execute(sql`SELECT provider, max(created_at) AS at FROM provider_calls
      WHERE status = 429 AND created_at >= now() - interval '1 day' GROUP BY provider`),
    db.execute(sql`SELECT max(ingested_at) AS at FROM raw_events`),
    db.execute(sql`SELECT route, started_at, finished_at FROM pipeline_runs ORDER BY route`),
    dataQualityCounts(db),
  ]);
  const depths = asRows<{ type: string; status: string; n: number }>(depthsRes);
  const queueTotals = new Map<string, number>();
  const pendingTypes: { type: string; n: number }[] = [];
  for (const row of depths) {
    const n = Number(row.n) || 0;
    queueTotals.set(row.status, (queueTotals.get(row.status) ?? 0) + n);
    if (row.status === "pending") pendingTypes.push({ type: row.type, n });
  }
  const queues = [...queueTotals.entries()].map(([status, n]) => ({ status, n }));
  return {
    queues,
    types: pendingTypes,
    depths,
    tokenCounts: asRows<{ status: string; n: number }>(tokenCounts),
    usage: asRows<{ provider: string; n: number }>(usage),
    throttles: asRows<{ provider: string; at: string | Date | null }>(throttles),
    lastIngestAt: asDate(asRows<{ at: string | Date | null }>(ingest)[0]?.at),
    runs: asRows<{ route: string; started_at: string | Date | null; finished_at: string | Date | null }>(runs),
    quality,
  };
}


/** Helius + ingest health for the top banner. Reads recent DB rows only — no RPC. */
export async function ingestBanner(db: AppDb) {
  const [helius, jobs, poll, buy, token] = await Promise.all([
    db.execute(sql`SELECT
      count(*)::int AS calls,
      count(*) FILTER (WHERE status IS NOT NULL AND status >= 400)::int AS errors,
      count(*) FILTER (WHERE status = 429)::int AS limited,
      max(created_at) FILTER (WHERE status = 429) AS last_429,
      max(created_at) FILTER (WHERE status IS NOT NULL AND status >= 400) AS last_error,
      max(created_at) FILTER (WHERE status IS NOT NULL AND status < 400) AS last_ok
    FROM provider_calls
    WHERE provider IN ('helius', 'rpc', 'wf_helius')
      AND created_at >= now() - interval '30 minutes'`),
    db.execute(sql`SELECT
      count(*)::int AS pending,
      count(*) FILTER (WHERE run_after <= now() - interval '20 minutes')::int AS overdue
    FROM pipeline_jobs WHERE status = 'pending' AND type = 'parse_rpc'`),
    db.execute(sql`SELECT max(last_polled_at) AS at FROM wallets`),
    db.execute(sql`SELECT max(ingested_at) AS at FROM raw_events`),
    db.execute(sql`SELECT max(first_seen_at) AS at FROM tokens`),
  ]);
  const h = asRows<{ calls: unknown; errors: unknown; limited: unknown; last_429: string | Date | null; last_error: string | Date | null; last_ok: string | Date | null }>(helius)[0];
  const j = asRows<{ pending: unknown; overdue: unknown }>(jobs)[0];
  const calls30m = asNumber(h?.calls) ?? 0;
  const errors30m = asNumber(h?.errors) ?? 0;
  const rateLimited30m = asNumber(h?.limited) ?? 0;
  const parseRpcPending = asNumber(j?.pending) ?? 0;
  const parseRpcOverdue = asNumber(j?.overdue) ?? 0;
  const lastWalletPollAt = asDate(asRows<{ at: string | Date | null }>(poll)[0]?.at);
  const lastParsedBuyAt = asDate(asRows<{ at: string | Date | null }>(buy)[0]?.at);
  const lastNewTokenAt = asDate(asRows<{ at: string | Date | null }>(token)[0]?.at);
  const stalePoll = !lastWalletPollAt || Date.now() - lastWalletPollAt.getTime() > 25 * 60_000;
  // A 429 / error is only "current" if it is recent AND no successful Helius call has happened since.
  // (Old behaviour flagged any 429 in the last 30 min, so the banner stayed red long after recovery,
  // e.g. after the Helius key was swapped.)
  const last429 = asDate(h?.last_429);
  const lastError = asDate(h?.last_error);
  const lastOk = asDate(h?.last_ok);
  const CURRENT_MS = 10 * 60_000;
  const stillFailing = (at: Date | null) => Boolean(at && Date.now() - at.getTime() <= CURRENT_MS && (!lastOk || lastOk.getTime() < at.getTime()));
  const status =
    stillFailing(last429) ? "rate_limited" as const
    : stillFailing(lastError) || parseRpcOverdue > 0 || stalePoll ? "degraded" as const
    : "ok" as const;
  return {
    status,
    calls30m,
    errors30m,
    rateLimited30m,
    last429At: last429?.toISOString() ?? null,
    lastOkAt: lastOk?.toISOString() ?? null,
    stalePoll,
    parseRpcPending,
    parseRpcOverdue,
    lastWalletPollAt: lastWalletPollAt?.toISOString() ?? null,
    lastParsedBuyAt: lastParsedBuyAt?.toISOString() ?? null,
    lastNewTokenAt: lastNewTokenAt?.toISOString() ?? null,
  };
}

/** Indexed live membership; do not cache across queue jobs. */
export async function isWatchedAddress(db: AppDb, address: string): Promise<boolean> {
  const rows = await db.select({ address: wallets.address }).from(wallets)
    .where(and(eq(wallets.address, address), eq(wallets.enabled, true))).limit(1);
  return rows.length > 0;
}

export async function watchedAddressSet(db: AppDb): Promise<Set<string>> {
  const rows = await db.select({ address: wallets.address }).from(wallets).where(and(eq(wallets.enabled, true),sql`${wallets.pollTier} IN ('primary','secondary')`));
  return new Set(rows.map((row) => row.address));
}

export { and, asc, desc, eq, wallets, tokens, rawEvents };

/** Separate lease for wallet polling (own table: pipeline_lock only allows id 1). Never throws; false means skip. */
export async function tryWalletLease(db: AppDb, holder: string): Promise<boolean> {
  try {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wallet_poll_lock (id int PRIMARY KEY, holder text, locked_at timestamptz)`);
    await db.execute(sql`INSERT INTO wallet_poll_lock (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    const result = await db.execute(sql`UPDATE wallet_poll_lock SET holder = ${holder}, locked_at = now()
      WHERE id = 1 AND (holder IS NULL OR locked_at IS NULL OR locked_at < now() - interval '260 seconds')
      RETURNING holder`);
    return asRows<{ holder: string }>(result)[0]?.holder === holder;
  } catch {
    return false;
  }
}

export async function releaseWalletLease(db: AppDb, holder: string): Promise<void> {
  try {
    await db.execute(sql`UPDATE wallet_poll_lock SET holder = NULL, locked_at = NULL WHERE id = 1 AND holder = ${holder}`);
  } catch {
    // lease expires on its own after 260s
  }
}
