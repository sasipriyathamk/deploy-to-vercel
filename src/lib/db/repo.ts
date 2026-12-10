import { isProConfidence, recordProConfidence } from "@/lib/pro-alerts/readings";
import { alertsEnabled, recordCheckAlert, captureObservation } from "@/lib/alerts/store";
import { and, asc, desc, eq, sql } from "drizzle-orm";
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
import type { ScoreBreakdown } from "@/lib/logic/score";
import type { NormalizedEvent } from "@/lib/logic/parse";
import { positive } from "@/lib/logic/gains";
import { planDiscovery, isQuoteMint } from "@/lib/logic/junk";
import { majorSql } from "@/lib/logic/majors";
import { blankToNull, httpsUrl } from "@/lib/logic/metadata";
import { parseSocials, type TokenSocials } from "@/lib/logic/quality";
import { JOB_PRIORITY_SQL } from "@/lib/logic/queue";
import { isMultiIntelActive } from "@/lib/multi-intel";
import { TRADE_RECHECK_DEDUPE_MS } from "@/lib/logic/trade-touch";
import { venueFromPrograms } from "@/lib/logic/venue";

export type TokenRecord = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  decimals: number | null;
  firstSeenAt: Date | null;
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
  quoteHoldPriceUsd: number | null;
  quoteHoldMcapUsd: number | null;
  quoteHoldAt: Date | null;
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
    quoteHoldPriceUsd: asNumber(source.quoteHoldPriceUsd ?? source.quote_hold_price_usd),
    quoteHoldMcapUsd: asNumber(source.quoteHoldMcapUsd ?? source.quote_hold_mcap_usd),
    quoteHoldAt: asDate(source.quoteHoldAt ?? source.quote_hold_at),
    lastLiqUsd: asNumber(source.lastLiqUsd ?? source.last_liq_usd),
    lastVolM5: asNumber(source.lastVolM5 ?? source.last_vol_m5),
    lastVolH1: asNumber(source.lastVolH1 ?? source.last_vol_h1),
    lastVolH24: asNumber(source.lastVolH24 ?? source.last_vol_h24),
    lastBuysM5: asNumber(source.lastBuysM5 ?? source.last_buys_m5),
    lastSellsM5: asNumber(source.lastSellsM5 ?? source.last_sells_m5),
    lastBuysH1: asNumber(source.lastBuysH1 ?? source.last_buys_h1),
    lastSellsH1: asNumber(source.lastSellsH1 ?? source.last_sells_h1),
    lastBuyersEstimate: asNumber(source.lastBuyersEstimate ?? source.last_buyers_estimate),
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
    sniperStillHolding: asBoolean(source.sniperStillHolding ?? source.sniper_still_holding),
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
  const rows = await db.select().from(tokens).where(eq(tokens.mint, mint)).limit(1);
  return rows[0] ? mapToken(rows[0]) : null;
}

export async function insertTokenIfNew(
  db: AppDb,
  values: typeof tokens.$inferInsert,
): Promise<boolean> {
  const inserted = await db.insert(tokens).values(values).onConflictDoNothing({ target: tokens.mint }).returning();
  return inserted.length > 0;
}

export type TokenPatch = Partial<{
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
  quoteHoldPriceUsd: number | null;
  quoteHoldMcapUsd: number | null;
  quoteHoldAt: Date | null;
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

export async function updateToken(db: AppDb, mint: string, patch: TokenPatch): Promise<void> {
  patch = await keepConf80Waiting(db, mint, patch);
  if (Object.keys(patch).length === 0) return;
  if (isProConfidence(patch.confidence) || crossingCandidate(patch.confidence)) {
    await db.transaction(async (tx) => {
      const prev = await priorConfidence(tx, mint, patch.confidence);
      await tx.update(tokens).set(patch).where(eq(tokens.mint, mint));
      if (isProConfidence(patch.confidence)) await recordProConfidence(tx, mint, patch.lastCheckedAt ?? new Date(), patch.lastMcapUsd ?? null);
      await recordConfidenceCrossing(tx, mint, prev, patch.confidence, patch.lastCheckedAt ?? new Date());
    });
    return;
  }
  await db.update(tokens).set(patch).where(eq(tokens.mint, mint));
}

/** Score-history marks: a refresh that lifts confidence across one of these writes a 'refresh' row at that moment. */
export const CONFIDENCE_CROSSINGS = [85, 90] as const;

function crossingCandidate(next: number | null | undefined): boolean {
  return typeof next === "number" && Number.isFinite(next) && next >= CONFIDENCE_CROSSINGS[0];
}

export function crossedConfidence(prev: number | null, next: number | null | undefined): number | null {
  if (typeof next !== "number" || !Number.isFinite(next)) return null;
  let hit: number | null = null;
  for (const mark of CONFIDENCE_CROSSINGS) if (next >= mark && (prev == null || prev < mark)) hit = mark;
  return hit;
}

type SqlTx = Pick<AppDb, "execute">;

async function priorConfidence(tx: SqlTx, mint: string, next: number | null | undefined): Promise<number | null> {
  if (!crossingCandidate(next)) return null;
  const rows = asRows<{ confidence: unknown }>(await tx.execute(sql`SELECT confidence FROM tokens WHERE mint = ${mint}`));
  return asNumber(rows[0]?.confidence);
}

/**
 * Fresh-confidence score-history row when a DexScreener refresh crosses 85 or 90, so 90+ times are exact
 * (GMGN rows copy tokens.confidence and can lag). GMGN safety/momentum/flow are carried from tokens.gmgn.
 */
async function recordConfidenceCrossing(tx: SqlTx, mint: string, prev: number | null, next: number | null | undefined, at: Date): Promise<void> {
  if (!crossingCandidate(next) || crossedConfidence(prev, next) == null) return;
  const num = (key: string) => sql.raw(`CASE WHEN jsonb_typeof(t.gmgn->'${key}') = 'number' THEN (t.gmgn->>'${key}')::float8 END`);
  await tx.execute(sql`INSERT INTO token_score_history (mint, observed_at, source, confidence, safety, momentum, flow, price_usd, mcap_usd, liq_usd, holder_count, metrics)
    SELECT t.mint, ${at}, 'refresh', t.confidence,
      round(${num("safety")})::int, round(${num("momentum")})::int, round(${num("flow")})::int,
      t.last_price_usd, t.last_mcap_usd, t.last_liq_usd, round(${num("holderCount")})::int,
      jsonb_build_object('crossed', ${crossedConfidence(prev, next)}::int, 'prevConfidence', ${prev}::float8)
    FROM tokens t WHERE t.mint = ${mint}`);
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
  WHERE mint = ${mint}`);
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
export async function persistMarketCheck(db: AppDb, mint: string, patch: TokenPatch, row: Parameters<typeof insertCheck>[1]): Promise<void> {
  patch = await keepConf80Waiting(db, mint, patch);
  await db.transaction(async tx => {
    const prev = await priorConfidence(tx, mint, patch.confidence);
    await tx.update(tokens).set(patch).where(eq(tokens.mint,mint));
    const [check] = await tx.insert(tokenChecks).values({mint:row.mint,stage:row.stage,passed:row.passed,flags:row.flags,payload:row.payload,checkedAt:row.checkedAt ?? new Date()}).returning();
    if (isProConfidence(patch.confidence)) {
      await recordProConfidence(tx, mint, patch.lastCheckedAt ?? check.checkedAt, patch.lastMcapUsd ?? null);
    }
    await recordConfidenceCrossing(tx, mint, prev, patch.confidence, patch.lastCheckedAt ?? check.checkedAt);
    if (alertsEnabled()) await recordCheckAlert(tx,check);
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

export async function insertRawEvent(db: AppDb, event: NormalizedEvent): Promise<boolean> {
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
    })
    .onConflictDoNothing({ target: rawEvents.signature })
    .returning();
  if (inserted.length > 0) {
    await tx.update(wallets).set({ lastIngestAt: new Date() }).where(eq(wallets.address, event.wallet));
  }
  if (alertsEnabled() && inserted[0]?.mint) {
    await captureObservation(tx, inserted[0].mint, `raw:${event.signature}`, inserted[0].ingestedAt, "raw_event", inserted[0], null);
  }
  return inserted.length > 0;
  };
  return alertsEnabled() ? db.transaction(persist) : persist(db);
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
      rawJson: event.raw,
    })
    .where(eq(rawEvents.signature, event.signature)).returning();
  if (alertsEnabled() && updated[0]?.mint && (event.side === "buy" || event.side === "sell")) {
    await captureObservation(tx, updated[0].mint, `rpc:${event.signature}`, new Date(), "parsed_transaction", updated[0], null);
  }
  };
  if (alertsEnabled()) await db.transaction(persist); else await persist(db);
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

export async function claimJobs(db: AppDb, limit: number): Promise<ClaimedJob[]> {
  const result = await db.execute(sql`WITH cte AS (
    SELECT id FROM pipeline_jobs
    WHERE status = 'pending' AND run_after <= now()
    ORDER BY (EXISTS (SELECT 1 FROM multi_intel mi WHERE mi.mint = pipeline_jobs.payload->>'mint' AND mi.wallet_count >= 2)) DESC,
      ${sql.raw(JOB_PRIORITY_SQL)}, run_after, id
    LIMIT ${limit}
    FOR UPDATE SKIP LOCKED
  )
  UPDATE pipeline_jobs AS job
  SET status = 'running', attempts = job.attempts + 1, locked_at = now()
  FROM cte
  WHERE job.id = cte.id
  RETURNING job.id, job.type, job.payload, job.attempts`);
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
  const filter = only && only.length ? sql`AND address IN (${sql.join(only.map((a) => sql`${a}`), sql`, `)})` : sql``;
  const result = await db.execute(sql`SELECT address, label, last_signature, resume_before
    FROM wallets
    WHERE enabled = true ${filter}
    ORDER BY last_polled_at ASC NULLS FIRST
    LIMIT ${limit}`);
  return asRows<{ address: string; label: string; last_signature: string | null; resume_before: string | null }>(result);
}

export async function markWalletPolled(
  db: AppDb,
  address: string,
  signature: string | null,
  resumeBefore: string | null = null,
  throttled = false,
): Promise<void> {
  if (throttled) {
    await db.execute(sql`UPDATE wallets SET
      last_polled_at = now(),
      resume_before = ${resumeBefore},
      last_signature = COALESCE(${signature}, last_signature),
      throttle_count = COALESCE(throttle_count, 0) + 1,
      last_throttled_at = now()
      WHERE address = ${address}`);
    return;
  }
  await db
    .update(wallets)
    .set({
      lastPolledAt: new Date(),
      resumeBefore,
      ...(signature ? { lastSignature: signature } : {}),
    })
    .where(eq(wallets.address, address));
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
  return asNumber(asRows<{ n: unknown }>(result)[0]?.n) ?? 0;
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
    if (plan.action === "track") await enqueueMintJobIfAbsent(db, "enrich_t0", row.mint);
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

export async function readCache<T>(db: AppDb, key: string, ttlMs: number): Promise<T | null> {
  const result = await db.execute(sql`SELECT payload, fetched_at FROM market_cache WHERE cache_key = ${key}`);
  const row = asRows<{ payload: T; fetched_at: string | Date }>(result)[0];
  if (!row) return null;
  const fetched = asDate(row.fetched_at);
  if (!fetched || Date.now() - fetched.getTime() > ttlMs) return null;
  return row.payload;
}

export async function writeCache(db: AppDb, key: string, payload: unknown): Promise<void> {
  await db.execute(sql`INSERT INTO market_cache (cache_key, payload, fetched_at)
    VALUES (${key}, ${JSON.stringify(payload)}::jsonb, now())
    ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = now()`);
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

export type FreshnessBand = {
  total: number;
  stale30m: number;
  p50AgeSeconds: number | null;
  p95AgeSeconds: number | null;
};

/**
 * Check age is a monitoring proxy. A watching token counts as fresh when either the gains
 * check (`last_checked_at`) or the live price pass (`price_at`) is recent. The live cron
 * writes `price_at` and does not touch `last_checked_at`.
 */
export async function watchingFreshness(db: AppDb) {
  const result = await db.execute(sql`WITH w AS (
    SELECT
      t.last_checked_at,
      t.price_at,
      GREATEST(t.last_checked_at, t.price_at) AS seen_at,
      CASE
        WHEN (
          (c.mint IS NOT NULL AND COALESCE(t.last_mcap_usd, c.entry_mcap_usd, 0) >= ${SLOW_LANE_MIN_MCAP_USD}
            AND (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${SLOW_LANE_MAX_MCAP_USD}))
          OR (t.confidence >= ${HOT_LANE_MIN_CONF} AND t.last_mcap_usd >= ${HOT_LANE_MIN_MCAP_USD}
            AND t.last_mcap_usd <= ${SLOW_LANE_MAX_MCAP_USD})
        ) THEN 'hot'
        WHEN t.last_mcap_usd BETWEEN ${SLOW_LANE_MIN_MCAP_USD} AND ${SLOW_LANE_MAX_MCAP_USD} THEN 'in_band'
        ELSE 'dust'
      END AS band
    FROM tokens t
    LEFT JOIN conf80_locks c ON c.mint = t.mint AND c.locked_at > now() - interval '24 hours'
    WHERE t.status = 'watching'
  )
  SELECT
    count(*)::int AS total,
    (count(*) FILTER (WHERE last_checked_at IS NULL AND price_at IS NULL))::int AS never_checked,
    (count(*) FILTER (WHERE seen_at IS NULL OR seen_at < now() - interval '30 minutes'))::int AS stale_30m,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM now() - seen_at)) AS p50_age_seconds,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM now() - seen_at)) AS p95_age_seconds,
    (count(*) FILTER (WHERE band = 'hot'))::int AS hot_total,
    (count(*) FILTER (WHERE band = 'hot' AND (seen_at IS NULL OR seen_at < now() - interval '30 minutes')))::int AS hot_stale_30m,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN band = 'hot' THEN extract(epoch FROM now() - seen_at) END) AS hot_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY CASE WHEN band = 'hot' THEN extract(epoch FROM now() - seen_at) END) AS hot_p95,
    (count(*) FILTER (WHERE band = 'in_band'))::int AS in_band_total,
    (count(*) FILTER (WHERE band = 'in_band' AND (seen_at IS NULL OR seen_at < now() - interval '30 minutes')))::int AS in_band_stale_30m,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN band = 'in_band' THEN extract(epoch FROM now() - seen_at) END) AS in_band_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY CASE WHEN band = 'in_band' THEN extract(epoch FROM now() - seen_at) END) AS in_band_p95,
    (count(*) FILTER (WHERE band = 'dust'))::int AS dust_total,
    (count(*) FILTER (WHERE band = 'dust' AND (seen_at IS NULL OR seen_at < now() - interval '30 minutes')))::int AS dust_stale_30m,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN band = 'dust' THEN extract(epoch FROM now() - seen_at) END) AS dust_p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY CASE WHEN band = 'dust' THEN extract(epoch FROM now() - seen_at) END) AS dust_p95
  FROM w`);
  const row = asRows<Record<string, unknown>>(result)[0] ?? {};
  const band = (prefix: string): FreshnessBand => ({
    total: asNumber(row[`${prefix}_total`]) ?? 0,
    stale30m: asNumber(row[`${prefix}_stale_30m`]) ?? 0,
    p50AgeSeconds: asNumber(row[`${prefix}_p50`]),
    p95AgeSeconds: asNumber(row[`${prefix}_p95`]),
  });
  return {
    total: asNumber(row.total) ?? 0,
    neverChecked: asNumber(row.never_checked) ?? 0,
    stale30m: asNumber(row.stale_30m) ?? 0,
    p50CheckAgeSeconds: asNumber(row.p50_age_seconds),
    p95CheckAgeSeconds: asNumber(row.p95_age_seconds),
    bands: { hot: band("hot"), inBand: band("in_band"), dust: band("dust") },
  };
}

export const SLOW_LANE_MIN_MCAP_USD = 5_000;
export const SLOW_LANE_MAX_MCAP_USD = 50_000_000;
export const SLOW_LANE_MINUTES = 60;
export const HOT_LANE_LIMIT = 60;
export const HOT_LANE_MIN_CONF = 78;
export const HOT_LANE_MIN_MCAP_USD = 8_000;
/** A hot token checked this recently is skipped by the hot lane (poll and recheck ticks are 3 to 7 min apart). */
export const HOT_LANE_FRESH_MINUTES = 4;
/**
 * Mints one gains-cron price pass may select. In-band tokens are ordered first and fully refreshed.
 * The tail is due dust. The cron deadline still stops the pass; this cap is only there so the
 * hourly dust book is not cut off after the in-band prefix.
 */
export const GAINS_BOOK_LIMIT = 1200;
/** Dust at or above this confidence is fully scored on its hourly pass. This is not a lock or alert floor. */
export const SLOW_LANE_FULL_CONF = 90;

/** Stored MC is on the hourly lane. Unknown MC stays on the every-pass lane. */
export function isSlowLaneMcap(mcap: number | null | undefined): boolean {
  if (mcap == null || !Number.isFinite(mcap)) return false;
  return mcap < SLOW_LANE_MIN_MCAP_USD || mcap > SLOW_LANE_MAX_MCAP_USD;
}

/**
 * A quote with no positive MC does not prove the token climbed back into $5K–$50M.
 * Exactly $5K and exactly $50M are in band.
 */
export function mcapStillSlow(mcap: number | null | undefined): boolean {
  if (mcap == null || !Number.isFinite(mcap) || mcap <= 0) return true;
  return mcap < SLOW_LANE_MIN_MCAP_USD || mcap > SLOW_LANE_MAX_MCAP_USD;
}

/**
 * Hot lane, refreshed on every poll and recheck tick: tokens locked in the last 24h (still above dust) and
 * watching tokens at conf >= 78 with MC >= $8K. Locked first, then stalest first. Majors never qualify.
 */
export async function hotLaneMints(db: AppDb, limit = HOT_LANE_LIMIT): Promise<string[]> {
  const result = await db.execute(sql`SELECT t.mint FROM tokens t
    LEFT JOIN conf80_locks c ON c.mint = t.mint AND c.locked_at > now() - interval '24 hours'
    WHERE t.status IN ('watching', 'candidate')
      AND (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${SLOW_LANE_MAX_MCAP_USD})
      AND (
        (c.mint IS NOT NULL AND COALESCE(t.last_mcap_usd, c.entry_mcap_usd, 0) >= ${SLOW_LANE_MIN_MCAP_USD})
        OR (t.status = 'watching' AND t.confidence >= ${HOT_LANE_MIN_CONF} AND t.last_mcap_usd >= ${HOT_LANE_MIN_MCAP_USD})
      )
      AND (t.last_checked_at IS NULL OR t.last_checked_at < now() - (${HOT_LANE_FRESH_MINUTES} * interval '1 minute'))
    ORDER BY (c.mint IS NOT NULL) DESC, t.last_checked_at ASC NULLS FIRST, t.mint ASC
    LIMIT ${limit}`);
  return asRows<{ mint: string }>(result).map((row) => row.mint);
}

/**
 * Stop tracking non-memecoin majors (wrapped, stables, LSTs, tokenized stocks, protocol tokens): status
 * rejected_junk + archive_reason 'major'. Idempotent; rows and history are kept.
 */
export async function excludeMajors(db: AppDb): Promise<number> {
  const result = await db.execute(sql.raw(`UPDATE tokens t SET status = 'rejected_junk', archive_reason = 'major',
      archived_at = COALESCE(t.archived_at, now())
    WHERE t.status <> 'rejected_junk' AND ${majorSql("t")}
    RETURNING t.mint`));
  return asRows<{ mint: string }>(result).length;
}

/**
 * GMGN rank trigger: rank-list tokens that are locked or at conf >= 78 whose GMGN MC is 30%+ away from our
 * last DexScreener MC get the existing deduped trade recheck (GMGN MC is only the trigger, never scored).
 */
export async function enqueueRankMoveRechecks(db: AppDb, ranked: { mint: string; mcap: number | null }[], limit = 10): Promise<string[]> {
  const rows = ranked.filter((r) => r.mcap != null && Number.isFinite(r.mcap) && r.mcap > 0);
  if (!rows.length) return [];
  const payload = JSON.stringify(rows.map((r) => ({ mint: r.mint, mc: r.mcap })));
  const due = asRows<{ mint: string }>(await db.execute(sql`SELECT t.mint FROM jsonb_to_recordset(${payload}::jsonb) AS v(mint text, mc float8)
    JOIN tokens t ON t.mint = v.mint
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE t.status IN ('watching', 'candidate') AND (c.mint IS NOT NULL OR t.confidence >= ${HOT_LANE_MIN_CONF})
      AND t.last_mcap_usd > 0 AND (v.mc >= t.last_mcap_usd * 1.3 OR v.mc <= t.last_mcap_usd * 0.7)
      AND (t.last_checked_at IS NULL OR t.last_checked_at < now() - interval '2 minutes')
    ORDER BY abs(ln(v.mc / t.last_mcap_usd)) DESC
    LIMIT ${limit}`));
  const queued: string[] = [];
  for (const row of due) if (await enqueueTradeRecheck(db, row.mint)) queued.push(row.mint);
  return queued;
}

/** Conf80-ready tokens first, then stalest watching tokens (gain refresh order). */
export async function gainRefreshMints(db: AppDb, limit: number): Promise<string[]> {
  // Multi Intel, then Conf80-ready, then in-band and recently-locked tokens, then due slow-lane tokens.
  // Dust (< $5K) and >$50M refresh about hourly. A no-quote attempt stamps slow_checked_at so the same
  // rows do not sit at the head of every tick. A lock from the last 24h that dipped under $5K stays in
  // the round-robin (with in-band), so a recovery is scored on the next gains pass.
  const result = await db.execute(sql`SELECT t.mint FROM tokens t
    LEFT JOIN conf80_ready r ON r.mint = t.mint AND r.locked_at IS NULL AND r.passing
    LEFT JOIN multi_intel m ON m.mint = t.mint AND m.wallet_count >= 2
    LEFT JOIN conf80_locks lk ON lk.mint = t.mint AND lk.locked_at > now() - interval '24 hours'
    WHERE (t.status = 'watching' OR r.mint IS NOT NULL OR (m.mint IS NOT NULL AND t.status = 'candidate'))
      AND (
        m.mint IS NOT NULL OR r.mint IS NOT NULL OR lk.mint IS NOT NULL
        OR t.last_mcap_usd IS NULL OR t.last_mcap_usd BETWEEN ${SLOW_LANE_MIN_MCAP_USD} AND ${SLOW_LANE_MAX_MCAP_USD}
        OR GREATEST(t.last_checked_at, t.slow_checked_at) IS NULL
        OR GREATEST(t.last_checked_at, t.slow_checked_at) < now() - (${SLOW_LANE_MINUTES} * interval '1 minute')
      )
    ORDER BY (m.mint IS NOT NULL) DESC, (r.mint IS NOT NULL) DESC,
      -- Unlocked dust / >$50M after in-band, so dust never eats the budget. A 24h lock sorts with in-band.
      (lk.mint IS NULL AND t.last_mcap_usd IS NOT NULL AND (t.last_mcap_usd < ${SLOW_LANE_MIN_MCAP_USD} OR t.last_mcap_usd > ${SLOW_LANE_MAX_MCAP_USD})) ASC,
      GREATEST(t.last_checked_at, t.slow_checked_at) ASC NULLS FIRST, t.score DESC, t.mint ASC
    LIMIT ${limit}`);
  return asRows<{ mint: string }>(result).map((row) => row.mint);
}

export type RefreshLane = { mcap: number | null; priority: boolean; confidence: number | null };

function asFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1" || value === "t" || value === "true") return true;
  if (value === 0 || value === "0" || value === "f" || value === "false") return false;
  return null;
}

/** Stored MC plus whether this mint must take the full score refresh (lock, Conf80-ready, or Multi Intel). */
export async function tokenRefreshLanes(db: AppDb, mints: string[]): Promise<Map<string, RefreshLane>> {
  const out = new Map<string, RefreshLane>();
  if (!mints.length) return out;
  const rows = asRows<{ mint: string; last_mcap_usd: unknown; confidence: unknown; priority: unknown }>(await db.execute(sql`
    SELECT t.mint, t.last_mcap_usd, t.confidence,
      (
        EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint AND c.locked_at > now() - interval '24 hours')
        OR EXISTS (SELECT 1 FROM conf80_ready r WHERE r.mint = t.mint AND r.locked_at IS NULL AND r.passing)
        OR EXISTS (SELECT 1 FROM multi_intel m WHERE m.mint = t.mint AND m.wallet_count >= 2)
      ) AS priority
    FROM tokens t
    WHERE t.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))`));
  for (const row of rows) {
    // Unknown priority fails open onto the full refresh. A false flag is the cheap slow lane.
    const priority = asFlag(row.priority);
    out.set(row.mint, {
      mcap: asNumber(row.last_mcap_usd),
      priority: priority !== false,
      confidence: asNumber(row.confidence),
    });
  }
  return out;
}

/**
 * Record a slow-lane attempt that returned no quote. Does not change last_checked_at, price_at, or MC,
 * and refuses priority tokens (24h lock, Conf80-ready, Multi Intel) so they stay at the front until a real read.
 */
export async function stampSlowLaneMisses(db: AppDb, mints: string[]): Promise<void> {
  if (!mints.length) return;
  await db.execute(sql`UPDATE tokens AS t SET slow_checked_at = now()
    WHERE t.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))
      AND t.last_mcap_usd IS NOT NULL
      AND (t.last_mcap_usd < ${SLOW_LANE_MIN_MCAP_USD} OR t.last_mcap_usd > ${SLOW_LANE_MAX_MCAP_USD})
      AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint AND c.locked_at > now() - interval '24 hours')
      AND NOT EXISTS (SELECT 1 FROM conf80_ready r WHERE r.mint = t.mint AND r.locked_at IS NULL AND r.passing)
      AND NOT EXISTS (SELECT 1 FROM multi_intel m WHERE m.mint = t.mint AND m.wallet_count >= 2)`);
}

export type SlowLaneQuote = {
  mint: string;
  price: number | null;
  mcap: number | null;
  liq: number | null;
  pairs: number | null;
  at: string;
};

/**
 * One write for slow-lane quotes that are still outside $5K–$50M. No score, no token_checks row.
 * The WHERE guard refuses an in-band MC, a priority token, or a row whose stored MC already left the slow lane.
 */
export async function applySlowLaneQuotes(db: AppDb, rows: SlowLaneQuote[]): Promise<void> {
  if (!rows.length) return;
  const payload = JSON.stringify(rows);
  await db.execute(sql`UPDATE tokens AS t SET
      last_price_usd = COALESCE(v.price, t.last_price_usd),
      last_mcap_usd = COALESCE(v.mcap, t.last_mcap_usd),
      last_liq_usd = COALESCE(v.liq, t.last_liq_usd),
      pair_count = COALESCE(v.pairs, t.pair_count),
      price_at = COALESCE(v.at, now()),
      last_checked_at = now()
    FROM jsonb_to_recordset(${payload}::jsonb) AS v(mint text, price float8, mcap float8, liq float8, pairs int, at timestamptz)
    WHERE t.mint = v.mint
      AND t.last_mcap_usd IS NOT NULL
      AND (t.last_mcap_usd < ${SLOW_LANE_MIN_MCAP_USD} OR t.last_mcap_usd > ${SLOW_LANE_MAX_MCAP_USD})
      AND (v.mcap IS NULL OR v.mcap < ${SLOW_LANE_MIN_MCAP_USD} OR v.mcap > ${SLOW_LANE_MAX_MCAP_USD})
      AND (t.confidence IS NULL OR t.confidence < ${SLOW_LANE_FULL_CONF})
      AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint AND c.locked_at > now() - interval '24 hours')
      AND NOT EXISTS (SELECT 1 FROM conf80_ready r WHERE r.mint = t.mint AND r.locked_at IS NULL AND r.passing)
      AND NOT EXISTS (SELECT 1 FROM multi_intel m WHERE m.mint = t.mint AND m.wallet_count >= 2)`);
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
  const [queues, types, depths, tokenCounts, usage, throttles, ingest, runs, quality] = await Promise.all([
    db.execute(sql`SELECT status, count(*)::int AS n FROM pipeline_jobs GROUP BY status`),
    db.execute(sql`SELECT type, count(*)::int AS n FROM pipeline_jobs WHERE status = 'pending' GROUP BY type`),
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
  return {
    queues: asRows<{ status: string; n: number }>(queues),
    types: asRows<{ type: string; n: number }>(types),
    depths: asRows<{ type: string; status: string; n: number }>(depths),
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
      count(*) FILTER (WHERE status = 'pending')::int AS pending,
      count(*) FILTER (WHERE status = 'pending' AND run_after <= now() - interval '20 minutes')::int AS overdue
    FROM pipeline_jobs WHERE type = 'parse_rpc'`),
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

export async function watchedAddressSet(db: AppDb): Promise<Set<string>> {
  const rows = await db.select({ address: wallets.address }).from(wallets).where(eq(wallets.enabled, true));
  return new Set(rows.map((row) => row.address));
}

export { and, asc, desc, eq, wallets, tokens, rawEvents };

/** Separate lease for wallet polling (own table: pipeline_lock only allows id 1). Never throws; false means skip. */
export async function tryWalletLease(db: AppDb, holder: string): Promise<boolean> {
  try {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS wallet_poll_lock (id int PRIMARY KEY, holder text, locked_at timestamptz)`);
    await db.execute(sql`INSERT INTO wallet_poll_lock (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
    const result = await db.execute(sql`UPDATE wallet_poll_lock SET holder = ${holder}, locked_at = now()
      WHERE id = 1 AND (holder IS NULL OR locked_at IS NULL OR locked_at < now() - interval '60 seconds')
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
    // lease expires on its own after 60s
  }
}
