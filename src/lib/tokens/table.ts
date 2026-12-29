import { confidenceEntries } from "@/lib/tokens/confidence-entry";
import { isSourceLabel, sourceLabelsOf } from "@/lib/sources/labels";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { conf80Summary, type Conf80Row, type Conf80Summary } from "@/lib/conf80/book";
import type { GmgnMetrics } from "@/lib/gmgn/scores";
import { exceedsMaxMcap, mcapFlags } from "@/lib/market-bands";
import { loadLifecycleMap } from "@/lib/lifecycle/sync";
import { stripMilestones } from "@/lib/logic/lifecycle";
import { aPlusInputFromSources } from "@/lib/alerts/a-plus";
import { evaluateAPlusCatalyst } from "@/lib/logic/a-plus-catalyst";
import { loadMultiMap } from "@/lib/multi-intel";
import { drawdownFrom, lockOverviewOf, type LockInfo, type LockOverview, type TokenRow, type Conf80Ready } from "@/lib/tokens/view";

export type TokenTable = { rows: TokenRow[]; stats: Omit<Conf80Summary, "rows">; lockOverview: LockOverview; generatedAt: string };

const num = (v: unknown): number | null => {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

export function lockInfo(c: Conf80Row): LockInfo {
  return {
    lockedAt: c.lockedAt,
    peakAt: c.peakAt,
    entryConfidence: c.entryConfidence,
    minConfidence: c.minConfidence,
    entryPriceUsd: c.entryPriceUsd,
    entryMcapUsd: c.entryMcapUsd,
    gainPct: c.gainPct,
    peakGainPct: c.peakGainPct,
    entrySafety: c.entrySafety,
    entryMomentum: c.entryMomentum,
    entryFlow: c.entryFlow,
    relock: c.relock,
    aPlusAtLock: c.aPlusAtLock,
  };
}

export function launchpadFromMint(mint: string): string | null {
  if (mint.endsWith("pump")) return "Pump.fun";
  if (mint.endsWith("bonk")) return "Bonk";
  if (mint.endsWith("BAGS")) return "Bags";
  if (mint.endsWith("moon")) return "Moonshot";
  return null;
}


/** Label/filter fields only — drop the rest of the GMGN blob from list payloads. */
const GMGN_LIST = [
  "smartDegen", "renowned", "mintRenounced", "freezeRenounced", "honeypot",
  "rugRatio", "bundlerRate", "devHoldRate", "insiderRate", "top10Rate", "creatorCreated",
] as const;

export function slimGmgn(g: Partial<GmgnMetrics> | null): Partial<GmgnMetrics> | null {
  if (!g) return null;
  const out: Partial<GmgnMetrics> = {};
  let any = false;
  for (const k of GMGN_LIST) {
    const v = g[k];
    if (v != null) { (out as Record<string, unknown>)[k] = v; any = true; }
  }
  return any ? out : null;
}

/** Map a raw tokens row (+ optional lock and 1h-ago confidence) to the table row. */
export function rowFromToken(t: Record<string, unknown>, lock: Conf80Row | null, confAgo: number | null): TokenRow {
  const g = t.gmgn && typeof t.gmgn === "object" ? (t.gmgn as Partial<GmgnMetrics> & Record<string, unknown>) : null;
  const mint = String(t.mint);
  const mcap = num(t.last_mcap_usd) ?? num(g?.mcapUsd);
  const peakMcap = Math.max(num(t.ath_mcap_usd) ?? 0, mcap ?? 0) || null;
  const confidence = num(t.confidence);
  const createdAt = g?.createdAt ? new Date(Number(g.createdAt) * 1000).toISOString() : iso(t.first_seen_at);
  const flags = mcapFlags(mcap ?? lock?.entryMcapUsd);
  const late = lock ? lock.late : flags.late;
  const conviction = lock ? lock.conviction : flags.conviction;
  return {
    mint,
    symbol: (t.symbol as string | null) ?? lock?.symbol ?? null,
    name: (t.name as string | null) ?? null,
    imageUrl: (t.image_url as string | null) ?? null,
    status: String(t.status ?? "unknown"),
    createdAt,
    priceUsd: num(t.last_price_usd) ?? num(g?.priceUsd),
    mcapUsd: mcap,
    entryMcapUsd: num(t.first_alert_mcap_usd) ?? num(t.entry_mcap_usd),
    liqUsd: num(t.last_liq_usd) ?? num(g?.liqUsd),
    volH1: num(t.last_vol_h1),
    holders: num(g?.holderCount),
    confidence,
    confDelta: confidence != null && confAgo != null ? confidence - confAgo : null,
    safety: num(g?.safety),
    momentum: num(g?.momentum),
    flow: num(g?.flow),
    gainPct: num(t.gain_pct),
    peakGainPct: num(t.ath_gain_pct),
    drawdownPct: drawdownFrom(mcap, peakMcap),
    peakMcapUsd: peakMcap,
    priceAt: t.price_at || t.last_checked_at ? Math.max(t.price_at ? new Date(t.price_at as string).getTime() : 0, t.last_checked_at ? new Date(t.last_checked_at as string).getTime() : 0) : null,
    late,
    conviction,
    launchpad: (g?.launchpad as string | null | undefined) ?? launchpadFromMint(mint),
    gmgn: slimGmgn(g),
    lock: lock ? lockInfo(lock) : null,
    sourceLabel: (t.source_label as string | null) ?? null,
    discoveredBy: isSourceLabel(t.discovery_source) ? t.discovery_source : null,
    sources: sourceLabelsOf(t.discovery_sources),
    lifecycle: null,
    alertedAt: iso(t.first_alert_at),
    aPlus: evaluateAPlusCatalyst(aPlusInputFromSources(t)),
  };
}

export const TOKEN_COLUMNS = `t.mint, t.symbol, t.name, t.image_url, t.status, t.first_seen_at, t.last_price_usd, t.last_mcap_usd,
  t.last_liq_usd, t.last_vol_h1, t.last_vol_m5, t.last_buys_m5, t.pair_count, t.t5_vol_m5, t.first_seen_price_usd,
  t.first_alert_mcap_usd, t.entry_mcap_usd, t.confidence, t.confidence_reasons, t.gain_pct, t.ath_gain_pct, t.ath_mcap_usd,
  t.promotion_hits, t.source_label, t.last_vol_h24, t.last_buys_h1, t.last_sells_h1, t.last_sells_m5,
  t.sniper_buy_sol, t.sniper_still_holding, t.sniper_wallet, t.ath_at, t.price_at, t.last_checked_at,
  t.pair_created_at, t.last_price_change_h1, t.top10_pct, t.discovery_source, t.discovery_sources, t.gmgn - 'src' - 'at' AS gmgn`;

/** Confidence reading closest to 1h ago (within 24h), per mint. */
async function confidenceAgo(db: AppDb, mint?: string): Promise<Map<string, number>> {
  const rows = asRows<{ mint: string; confidence: unknown }>(await db.execute(sql`
    SELECT DISTINCT ON (mint) mint, confidence FROM token_score_history
    WHERE observed_at <= now() - interval '1 hour' AND observed_at > now() - interval '24 hours'
      AND confidence IS NOT NULL ${mint ? sql`AND mint = ${mint}` : sql``}
    ORDER BY mint, observed_at DESC`));
  return new Map(rows.map((r) => [r.mint, num(r.confidence)!]));
}

/** Unlocked conf80_ready rows (ready_at kept from the first time every other check passed). */
async function readyMap(db: AppDb, mint?: string): Promise<Map<string, Conf80Ready>> {
  try {
    const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT mint, ready_at, reason, last_mcap_usd, passing FROM conf80_ready
      WHERE locked_at IS NULL ${mint ? sql`AND mint = ${mint}` : sql``}`));
    return new Map(rows.map((r) => [String(r.mint), {
      readyAt: iso(r.ready_at) ?? new Date().toISOString(), reason: String(r.reason), mcapUsd: num(r.last_mcap_usd), passing: r.passing === true || r.passing === "t",
    }]));
  } catch {
    return new Map();
  }
}

/** Every scored token (plus any conf80 lock), read-only. */
export async function tokenTable(db: AppDb): Promise<TokenTable> {
  const summary = await conf80Summary(db);
  const locks = new Map(summary.rows.map((r) => [r.mint, r]));
  const [raw, ago] = await Promise.all([
    db.execute(sql.raw(`SELECT ${TOKEN_COLUMNS} FROM tokens t
      WHERE t.confidence IS NOT NULL OR EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)`)),
    confidenceAgo(db),
  ]);
  const rows = asRows<Record<string, unknown>>(raw).map((t) =>
    rowFromToken(t, locks.get(String(t.mint)) ?? null, ago.get(String(t.mint)) ?? null),
  ).filter((r) => !exceedsMaxMcap(r.mcapUsd, r.entryMcapUsd, r.lock?.entryMcapUsd));
  const mints = rows.map((r) => r.mint);
  const [life, ready, multi, entries] = await Promise.all([loadLifecycleMap(db, mints), readyMap(db), loadMultiMap(db), confidenceEntries(db, mints)]);
  for (const r of rows) {
    r.confidenceEntry = entries.get(r.mint) ?? null;
    r.multi = multi.get(r.mint) ?? null;
    const full = life.get(r.mint);
    r.lifecycle = full ? stripMilestones(full) : null;
    r.ready = r.lock ? null : ready.get(r.mint) ?? null;
  }
  const { rows: _drop, ...stats } = summary;
  void _drop;
  const lockOverview = lockOverviewOf(rows);
  return {
    rows,
    stats: { ...stats, inProfit: lockOverview.inProfit, inProfitPct: lockOverview.inProfitPct, resolved: lockOverview.resolved },
    lockOverview,
    generatedAt: new Date().toISOString(),
  };
}

/** One tracked token with its raw row (for gates), or null if not in the DB. */
export async function tokenFromDb(db: AppDb, mint: string): Promise<{ row: TokenRow; raw: Record<string, unknown> } | null> {
  const raw = asRows<Record<string, unknown>>(await db.execute(sql`SELECT ${sql.raw(TOKEN_COLUMNS)}, t.score, t.score_breakdown FROM tokens t WHERE t.mint = ${mint}`))[0];
  if (!raw) return null;
  const lock = (await conf80Summary(db, mint)).rows[0] ?? null;
  const ago = await confidenceAgo(db, mint);
  const row = rowFromToken(raw, lock, ago.get(mint) ?? null);
  row.confidenceEntry = (await confidenceEntries(db, [mint])).get(mint) ?? null;
  const life = await loadLifecycleMap(db, [mint]);
  row.lifecycle = life.get(mint) ?? null;
  row.ready = row.lock ? null : (await readyMap(db, mint)).get(mint) ?? null;
  row.multi = (await loadMultiMap(db, mint)).get(mint) ?? null;
  return { row, raw };
}

