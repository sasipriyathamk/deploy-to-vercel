import {storedMarketClockDisplay} from "./checkpoint-evidence";
import { quarantinedPeak } from "@/lib/conf80/integrity";
/**
 * Read-only data for the app screens. Single-token ownership may use bounded external reads. No writes or syncs.
 * Ingestion (crons, scoring, locks, Intel, lifecycle, gains) fills these tables; the UI just reads them.
 */
import { entryBandSql, type EntryBand } from "./entry-bands";
import type { DnFilter } from "./deepnets";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";
import { INTEL_MAX_MCAP_USD, INTEL_MIN_CONF, INTEL_MIN_MCAP_USD } from "@/lib/intel/gate";
import { DEAD_MC_USD } from "@/lib/logic/lifecycle";

export type Tab = "all" | "locked" | "intel";
export const TABS: Tab[] = ["all", "locked", "intel"];
export const CONF_STEPS = [0, 80, 85, 90] as const;
export type ConfStep = (typeof CONF_STEPS)[number];
export const LIST_LIMIT = 20;
export const LIST_MAX_PAGES = 100;
export function listPageOf(v: unknown) {
  const n=Number(v); return Number.isFinite(n)?Math.min(LIST_MAX_PAGES,Math.max(1,Math.floor(n))):1;
}
export function listScope(total: number,page:number) {
  const pages=Math.max(1,Math.min(LIST_MAX_PAGES,Math.ceil(total/LIST_LIMIT)));
  return {pages,capped:total>LIST_LIMIT*LIST_MAX_PAGES,accessible:Math.min(total,LIST_LIMIT*LIST_MAX_PAGES),outOfRange:total>0&&page>pages};
}
/** Win = sticky 2x. Loss = never 2x and now at or below 0.15x of entry, or under the $5K dead line. */
export const LOSS_X = 0.15;
/** "Running now" needs a price seen in the last 2 hours. */
export const LIVE_FRESH_MS = 2 * 3_600_000;
export const RUNNER_LIMIT = 30;

export const tabOf = (v: unknown): Tab => (v === "locked" || v === "intel" ? v : "all");
export const confOf = (v: unknown): ConfStep => {
  const n = Number(v);
  return (CONF_STEPS as readonly number[]).includes(n) ? (n as ConfStep) : 0;
};

export type TokenItem = {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  /** When Keel first saw the token (ms). */
  seenAt: number | null;
  /** Token launch time when known (GMGN createdAt / pair created), ms. */
  createdAt: number | null;
  mcap: number | null;
  priceAt: number | null;
  priceTimeUnknown?: boolean;
  confidence: number | null;
  status: string;
  graduated: boolean;
  lock: { at: number; conf: number; entry: number | null; peak: number | null; hit2x: boolean; relock: boolean } | null;
  intel: { at: number; entry: number | null; source: string | null } | null;
  /** Gain basis: "lock" (vs lock entry MC), "intel" (vs Intel entry MC) or "seen" (vs first-seen MC). */
  basis: "lock" | "intel" | "seen" | null;
  baseMcap: number | null;
  /** Current MC / basis MC. */
  nowX: number | null;
  /** Highest MC after basis / basis MC (floored at the current MC). */
  peakX: number | null;
};

/** Hide any token whose current MC is under $5K (aliases t tokens, c conf80_locks, l intel_live). Unpriced tokens stay. */
export const MC_OK_SQL = `COALESCE((SELECT v.mc FROM (VALUES (t.last_mcap_usd, t.price_at, 1), (c.cur_mcap_usd, NULL::timestamptz, 3), (l.mcap_usd, l.price_at, 2)) v(mc, at, src) WHERE v.mc > 0 ORDER BY v.at DESC NULLS LAST, v.src LIMIT 1), ${DEAD_MC_USD}) >= ${DEAD_MC_USD}`;

const ms = (v: unknown): number | null => asDate(v)?.getTime() ?? null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown): boolean => v === true || v === "t" || v === "true";

/** Shared SELECT: token + lock + Intel entry + live, with "now" MC = freshest of pipeline / lock row / Intel live. */
const ITEM_SELECT = `
  t.mint, t.symbol, t.name, t.image_url, t.first_seen_at, t.first_seen_mcap_usd, t.confidence, t.status, t.graduated,
  t.ath_mcap_usd, t.pair_created_at, t.gmgn->>'createdAt' AS gmgn_created,
  t.last_mcap_usd AS tok_mcap, t.price_at AS tok_at,
  c.locked_at, c.entry_confidence, c.entry_mcap_usd AS lock_entry, CASE WHEN ${quarantinedPeak("c")} THEN NULL ELSE c.peak_mcap_usd END AS lock_peak, c.cur_mcap_usd AS lock_cur,
   c.hit_2x_at AS lock_hit2x, c.relock AS lock_relock,
  ie.entry_at AS intel_at, ie.entry_mcap_usd AS intel_entry, ie.entry_source AS intel_source,
  l.mcap_usd AS live_mcap, l.price_at AS live_at, l.peak_mcap_usd AS intel_peak`;

const ITEM_JOINS = `
  FROM tokens t
  LEFT JOIN conf80_locks c ON c.mint = t.mint
  LEFT JOIN LATERAL (
    SELECT e.entry_at, e.entry_mcap_usd, e.entry_source FROM intel_entries e
    LEFT JOIN multi_intel m ON m.mint = e.mint
    WHERE e.mint = t.mint AND e.excluded_at IS NULL AND (e.snapshot->>'conf')::float8 >= ${INTEL_MIN_CONF}
      AND (e.entry_source = 'lock' OR m.wallet_count >= 2)
    ORDER BY e.entry_at DESC LIMIT 1) ie ON true
  LEFT JOIN intel_live l ON l.mint = t.mint`;

/** Pick the freshest current MC among the pipeline, the lock row and the Intel live row. */
export function freshestMcap(cands: { mc: number | null; at: number | null }[]): { mc: number | null; at: number | null } {
  let best: { mc: number | null; at: number | null } = { mc: null, at: null };
  for (const c of cands) {
    if (c.mc == null || !Number.isFinite(c.mc) || !(c.mc > 0)) continue;
    if (best.mc == null || (c.at ?? 0) > (best.at ?? 0)) best = c;
  }
  return best;
}

export function itemFromRow(r: Record<string, unknown>): TokenItem {
  const now = freshestMcap([
    { mc: asNumber(r.tok_mcap), at: ms(r.tok_at) },
    { mc: asNumber(r.live_mcap), at: ms(r.live_at) },
    // Lock synchronization can update without a market observation. Retain undated fallback only.
    { mc: asNumber(r.lock_cur), at: null },
  ]);
  const lockAt = ms(r.locked_at);
  const lock = lockAt != null ? {
    at: lockAt,
    conf: asNumber(r.entry_confidence) ?? 0,
    entry: asNumber(r.lock_entry),
    peak: asNumber(r.lock_peak),
    hit2x: r.lock_hit2x != null,
    relock: bool(r.lock_relock),
  } : null;
  const intelAt = ms(r.intel_at);
  const intel = intelAt != null ? { at: intelAt, entry: asNumber(r.intel_entry), source: str(r.intel_source) } : null;
  const seenMc = asNumber(r.first_seen_mcap_usd);
  let basis: TokenItem["basis"] = null;
  let base: number | null = null;
  let peak: number | null = null;
  if (lock) { basis = "lock"; base = lock.entry != null && lock.entry > 0 ? lock.entry : null; peak = lock.peak; }
  else if (intel?.entry && intel.entry > 0) { basis = "intel"; base = intel.entry; peak = asNumber(r.intel_peak); }
  else if (seenMc && seenMc > 0) { basis = "seen"; base = seenMc; peak = asNumber(r.ath_mcap_usd); }
  const nowX = base && now.mc != null ? now.mc / base : null;
  const peakX = base ? Math.max(peak ?? 0, now.mc ?? 0) / base || null : null;
  const gc = asNumber(r.gmgn_created);
  return {
    mint: String(r.mint),
    symbol: str(r.symbol) ?? String(r.mint).slice(0, 5),
    name: str(r.name),
    image: str(r.image_url),
    seenAt: ms(r.first_seen_at),
    createdAt: gc ? gc * 1000 : ms(r.pair_created_at),
    mcap: now.mc,
    priceAt: now.at,
    priceTimeUnknown: bool(r.price_time_unknown),
    confidence: asNumber(r.confidence),
    status: String(r.status ?? "seen"),
    graduated: bool(r.graduated),
    lock,
    intel,
    basis,
    baseMcap: base,
    nowX,
    peakX: basis === "lock" && base != null && lock?.hit2x ? Math.max(peakX ?? 0, 2) : peakX,
  };
}

/** Filter before limiting so a review or mint can be found beyond the first page. */
export async function loadList(db:AppDb,tab:Tab,conf:ConfStep,query:string,dn:DnFilter,page:number,mc:EntryBand="any") {
  const confSql = conf === 0 ? "" : tab === "locked" ? `AND c.entry_confidence >= ${conf}` : `AND t.confidence >= ${conf}`;
  const where =
    tab === "locked" ? `c.mint IS NOT NULL` :
    tab === "intel" ? `ie.entry_at IS NOT NULL` :
    `t.first_seen_at IS NOT NULL`;
  const orderClock=tab==="locked"?"c.locked_at":tab==="intel"?"ie.entry_at":"t.first_seen_at";
  const search = query ? sql`AND (strpos(lower(t.symbol),lower(${query}))>0 OR strpos(lower(t.name),lower(${query}))>0 OR strpos(t.mint,${query})>0)` : sql``;
  const review = dn==="any" ? sql`` : dn==="unreviewed" ? sql`AND d.mint IS NULL` : sql`AND d.status=${dn}`;
  const entry = "CASE WHEN c.locked_at IS NOT NULL THEN c.entry_mcap_usd WHEN ie.entry_at IS NOT NULL AND ie.entry_mcap_usd > 0 THEN ie.entry_mcap_usd ELSE t.first_seen_mcap_usd END";
  // Exact filter keys evaluated once; details fetched only for the visible page.
  const safePage=listPageOf(page), offset=(safePage-1)*LIST_LIMIT;
  const predicate=sql`WHERE ${sql.raw(where+" "+confSql)} AND ${sql.raw(WALLET_ORIGIN_SQL)} AND NOT t.sniper_hold AND ${sql.raw(MC_OK_SQL)} ${search} ${review}`;
  const narrowFrom=sql`FROM tokens t LEFT JOIN conf80_locks c ON c.mint=t.mint
    LEFT JOIN intel_live l ON l.mint=t.mint LEFT JOIN keel_deepnets_reviews d ON d.mint=t.mint`;
  const broadFrom=sql`${sql.raw(ITEM_JOINS)} LEFT JOIN keel_deepnets_reviews d ON d.mint=t.mint`;
  const broadPredicate=sql`${predicate} ${sql.raw(entryBandSql(entry,mc))}`;
  const narrow=tab!=="intel"&&mc==="any";
  const from=narrow?narrowFrom:broadFrom,filter=narrow?predicate:broadPredicate;
  const result=asRows<{total:unknown;items:unknown}>(await db.execute(sql`
    WITH matching AS MATERIALIZED (
      SELECT t.mint,${sql.raw(orderClock)} AS sort_at ${from} ${filter}
    ), page_keys AS MATERIALIZED (
      SELECT mint,sort_at FROM matching ORDER BY sort_at DESC NULLS LAST,mint
      LIMIT ${LIST_LIMIT} OFFSET ${offset}
    ), page_rows AS (
      SELECT ${sql.raw(ITEM_SELECT)}, k.sort_at
      ${sql.raw(ITEM_JOINS.replace("FROM tokens t","FROM page_keys k JOIN tokens t ON t.mint=k.mint"))}
    )
    SELECT (SELECT count(*)::int FROM matching) AS total,
      COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.sort_at DESC NULLS LAST,p.mint) FROM page_rows p),'[]'::jsonb) AS items
    LIMIT 1`));
  const total=asNumber(result[0]?.total),rows=asJson<Record<string,unknown>[]>(result[0]?.items);
  if(total===null||!Number.isInteger(total)||total<0||!Array.isArray(rows))throw new Error("Filtered page/count unavailable");
  return {items:rows.map(itemFromRow),total};
}

/** Tab counts (whole DB, wallet-origin) for the current confidence step. */
export async function loadCounts(db: AppDb, conf: ConfStep): Promise<Record<Tab, number>> {
  const tc = conf === 0 ? "" : `AND t.confidence >= ${conf}`;
  const lc = conf === 0 ? "" : `AND c.entry_confidence >= ${conf}`;
  const r = asRows<Record<string, unknown>>(await db.execute(sql.raw(`
    SELECT
      count(*) FILTER (WHERE t.first_seen_at IS NOT NULL ${tc}) AS all_n,
      count(*) FILTER (WHERE c.mint IS NOT NULL ${lc}) AS locked_n,
      count(*) FILTER (WHERE true ${tc} AND EXISTS (
        SELECT 1 FROM intel_entries e LEFT JOIN multi_intel m ON m.mint=e.mint
        WHERE e.mint=t.mint AND e.excluded_at IS NULL
          AND (e.snapshot->>'conf')::float8 >= ${INTEL_MIN_CONF}
          AND (e.entry_source='lock' OR m.wallet_count>=2)
      )) AS intel_n
    FROM tokens t LEFT JOIN conf80_locks c ON c.mint=t.mint
    LEFT JOIN intel_live l ON l.mint=t.mint
    WHERE ${WALLET_ORIGIN_SQL} AND NOT t.sniper_hold AND ${MC_OK_SQL}`)))[0] ?? {};
  return { all: Number(r.all_n) || 0, locked: Number(r.locked_n) || 0, intel: Number(r.intel_n) || 0 };
}

/**
 * Performers: locked tokens running now, ranked by current MC vs lock entry MC.
 * Running = price seen within 2h, current MC at or above $5K, above the lock entry. Log-only (> $15M entry) excluded.
 */
export async function loadPerformers(db: AppDb, limit = RUNNER_LIMIT): Promise<TokenItem[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql.raw(`
    SELECT ${ITEM_SELECT} ${ITEM_JOINS}
    CROSS JOIN LATERAL (SELECT v.mc,v.at FROM
      (VALUES (t.last_mcap_usd,t.price_at,1),(l.mcap_usd,l.price_at,2),(c.cur_mcap_usd,NULL::timestamptz,3)) v(mc,at,src)
      WHERE v.mc>0 ORDER BY v.at DESC NULLS LAST,v.src LIMIT 1) q
    WHERE c.mint IS NOT NULL AND c.entry_mcap_usd >= ${INTEL_MIN_MCAP_USD} AND c.entry_mcap_usd <= ${INTEL_MAX_MCAP_USD}
      AND NOT COALESCE(c.relock, false) AND ${WALLET_ORIGIN_SQL}
      AND q.mc>=${DEAD_MC_USD} AND q.mc>c.entry_mcap_usd
      AND q.at>=c.locked_at AND q.at>=now()-make_interval(secs=>${LIVE_FRESH_MS/1000}) AND q.at<=now()
    ORDER BY q.mc/c.entry_mcap_usd DESC,t.mint
    LIMIT ${Math.max(0,Math.min(100,Math.floor(limit)||0))}`)));
  const now = Date.now(), cutoff = now - LIVE_FRESH_MS;
  return rows.map(itemFromRow)
    .filter((t) => t.nowX != null && t.nowX > 1 && t.mcap != null && t.mcap >= DEAD_MC_USD && t.priceAt != null && t.priceAt >= cutoff && t.priceAt <= now && t.lock != null && t.priceAt >= t.lock.at)
    .sort((a, b) => b.nowX! - a.nowX!)
    .slice(0, limit);
}

export type Outcome = "win" | "loss" | "open";
export function outcomeOf(entry: number | null, nowMc: number | null, peakX: number | null, hit2x: boolean): Outcome {
  if (hit2x || (peakX != null && peakX >= 2)) return "win";
  if (entry && entry > 0 && nowMc != null && (nowMc <= entry * LOSS_X || nowMc < DEAD_MC_USD)) return "loss";
  return "open";
}

export type ReviewRow = TokenItem & { outcome: Outcome; logOnly: boolean; peakAt: number | null; hit2xAt: number | null; relock: boolean; preGrad: boolean; pairCreatedAt: number | null };

/** Every Conf80 lock with its outcome, newest first. */
export async function loadReview(db: AppDb, includeHidden = false): Promise<ReviewRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql.raw(`
    SELECT ${ITEM_SELECT}, c.peak_at AS lock_peak_at, c.hit_2x_at AS lock_hit2x_at, c.relock, c.pre_graduation ${ITEM_JOINS}
    WHERE c.mint IS NOT NULL AND ${WALLET_ORIGIN_SQL} ${includeHidden ? "" : `AND ${MC_OK_SQL}`}
    ORDER BY c.locked_at DESC`)));
  return rows.map((r) => {
    const it = itemFromRow(r);
    const entry = it.lock?.entry ?? null;
    return {
      ...it,
      outcome: outcomeOf(entry, it.mcap, it.peakX, it.lock?.hit2x ?? false),
      logOnly: entry != null && entry > INTEL_MAX_MCAP_USD,
      peakAt: ms(r.lock_peak_at),
      hit2xAt: ms(r.lock_hit2x_at),
      relock: bool(r.relock),
      preGrad: bool(r.pre_graduation),
      pairCreatedAt: ms(r.pair_created_at),
    };
  });
}

/** The same frozen-entry cohort is used by all lock performance views. */
export function eligibleLockEntry(entry: number | null | undefined, relock = false): boolean {
  return !relock && entry != null && Number.isFinite(entry) && entry >= INTEL_MIN_MCAP_USD && entry <= INTEL_MAX_MCAP_USD;
}
export function statsEligible(r: ReviewRow): boolean {
  return !r.logOnly && eligibleLockEntry(r.lock?.entry, r.relock);
}
export function isVisibleLock(r: ReviewRow): boolean {
  return r.mcap == null || r.mcap >= DEAD_MC_USD;
}
export type ReviewStats = { locks: number; win: number; loss: number; open: number; winRate: number | null; medPeakX: number | null; medNowX: number | null; alive: number; hit3x: number; hit4x: number; hit5x: number; hit10x: number };
const median = (v: number[]): number | null => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
/** Stats over first locks in the $11K–$15M band (log-only and re-locks excluded). Win rate = win / (win + loss). */
export function reviewStats(rows: ReviewRow[]): ReviewStats {
  const s = rows.filter(statsEligible);
  const win = s.filter((r) => r.outcome === "win").length;
  const loss = s.filter((r) => r.outcome === "loss").length;
  return {
    locks: s.length, win, loss, open: s.length - win - loss,
    hit3x: s.filter((r) => (r.peakX ?? 0) >= 3).length,
    hit4x: s.filter((r) => (r.peakX ?? 0) >= 4).length,
    hit5x: s.filter((r) => (r.peakX ?? 0) >= 5).length,
    hit10x: s.filter((r) => (r.peakX ?? 0) >= 10).length,
    winRate: win + loss ? win / (win + loss) : null,
    medPeakX: median(s.map((r) => r.peakX).filter((n): n is number => n != null)),
    medNowX: median(s.map((r) => r.nowX).filter((n): n is number => n != null)),
    alive: s.filter((r) => r.nowX != null && r.nowX >= 1).length,
  };
}

export type ChartPoint = { t: number; mc: number };
import {current,ownership,poolFacts} from "./ownership.mjs";
export type TokenDetail = Awaited<ReturnType<typeof ownership>> & {
  item: TokenItem;
  liq: number | null; volH1: number | null; volH24: number | null; holders: number | null; holderSource:string|null; holderAt:number|null; top10: number | null;
  marketPriceClockAt?: number | null;
  storedClockEvidence?:ReturnType<typeof storedMarketClockDisplay>;
  buysH1: number | null; sellsH1: number | null; chgH1: number | null; firstSeenMcap: number | null; athMcap: number | null; athAt: number | null;
  venue: string | null; sniperWallet: string | null; sniperLabel: string | null; walletBuys: { wallet: string; label: string; at: number; sol: number | null }[];
  lockPeakAt: number | null; lockHit2xAt: number | null; preGrad: boolean;
  chart: ChartPoint[];
};

export async function loadTokenDetail(db: AppDb, mint: string, showLowMarketCap = false, enrichOwnership = true, includeLegacyWalletBuys = true): Promise<TokenDetail | null> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql.raw(`
    SELECT ${ITEM_SELECT}, t.last_liq_usd, t.last_vol_h1, t.last_vol_h24, t.gmgn,t.gmgn_at,
      (t.last_price_usd IS NOT NULL AND t.price_at IS NULL) AS price_time_unknown,
      t.last_buys_h1, t.last_sells_h1, t.last_price_change_h1, t.ath_at, t.venue, t.sniper_wallet, w.label AS sniper_label,
      c.peak_at AS lock_peak_at, c.hit_2x_at AS lock_hit2x_at, c.pre_graduation,
      t.market_receipt,t.first_seen_received_at,t.first_seen_quote_at,t.checkpoint_observations,
      c.entry_market_receipt,c.current_receipt_at,c.peak_price_observed_at,c.peak_mcap_observed_at,c.gain_observed_at,c.gain_basis,c.gain_pct
    ${ITEM_JOINS}
    LEFT JOIN wallets w ON w.address = t.sniper_wallet
    WHERE t.mint = '${mint.replace(/[^1-9A-HJ-NP-Za-km-z]/g, "")}'`)))[0];
  if (!r) return null;
  if (!showLowMarketCap && r.locked_at == null) { const cur = itemFromRow(r).mcap; if (cur != null && cur < DEAD_MC_USD) return null; }
  const [hist, buys] = await Promise.all([
    db.execute(sql`SELECT observed_at, mcap_usd FROM token_score_history WHERE mint = ${mint} AND mcap_usd > 0 ORDER BY observed_at DESC LIMIT 400`),
    includeLegacyWalletBuys ? db.execute(sql`SELECT r.wallet, COALESCE(w.label, '') AS label, min(COALESCE(r.block_time, r.ingested_at)) AS at, sum(abs(r.sol_delta)) AS sol
      FROM raw_events r JOIN wallets w ON w.address = r.wallet
      WHERE r.mint = ${mint} AND r.side = 'buy' AND NOT COALESCE(r.err, false)
      GROUP BY r.wallet, w.label ORDER BY at ASC LIMIT 20`) : [],
  ]);
  const chart = asRows<Record<string, unknown>>(hist)
    .map((h) => ({ t: ms(h.observed_at) ?? 0, mc: asNumber(h.mcap_usd) ?? 0 }))
    .filter((p) => p.t > 0 && p.mc > 0)
    .reverse();
  return {
    item: itemFromRow(r),
    liq: asNumber(r.last_liq_usd), volH1: asNumber(r.last_vol_h1), volH24: asNumber(r.last_vol_h24),
    ...(enrichOwnership ? await ownership(mint,current(r.gmgn,r.gmgn_at)) : {...current(r.gmgn,r.gmgn_at), ...poolFacts(mint,null,null)}),
    marketPriceClockAt: ms(r.tok_at),
    storedClockEvidence:storedMarketClockDisplay({mint,receipt:r.market_receipt,entryReceipt:r.entry_market_receipt,checkpoints:r.checkpoint_observations,firstReceived:r.first_seen_received_at,firstQuote:r.first_seen_quote_at,gainAt:r.gain_observed_at,gainBasis:r.gain_basis,gainPct:r.gain_pct,peakPriceAt:r.peak_price_observed_at,peakMcapAt:r.peak_mcap_observed_at,currentReceiptAt:r.current_receipt_at}),
    buysH1: asNumber(r.last_buys_h1), sellsH1: asNumber(r.last_sells_h1), chgH1: asNumber(r.last_price_change_h1),
    firstSeenMcap: asNumber(r.first_seen_mcap_usd), athMcap: asNumber(r.ath_mcap_usd), athAt: ms(r.ath_at),
    venue: str(r.venue), sniperWallet: str(r.sniper_wallet), sniperLabel: str(r.sniper_label),
    walletBuys: asRows<Record<string, unknown>>(buys).map((b) => ({ wallet: String(b.wallet), label: String(b.label || String(b.wallet).slice(0, 4)), at: ms(b.at) ?? 0, sol: asNumber(b.sol) })),
    lockPeakAt: ms(r.lock_peak_at), lockHit2xAt: ms(r.lock_hit2x_at), preGrad: bool(r.pre_graduation),
    chart,
  };
}

export type WalletRowUi = { address: string; label: string; enabled: boolean; createdAt: number | null; lastPolledAt: number | null; lastIngestAt: number | null };
export async function loadTrackedWallets(db: AppDb): Promise<WalletRowUi[]> {
  return asRows<Record<string, unknown>>(await db.execute(sql`SELECT address, label, enabled, created_at, last_polled_at, last_ingest_at FROM wallets ORDER BY created_at`))
    .map((w) => ({ address: String(w.address), label: String(w.label || String(w.address).slice(0, 4)), enabled: bool(w.enabled), createdAt: ms(w.created_at), lastPolledAt: ms(w.last_polled_at), lastIngestAt: ms(w.last_ingest_at) }));
}
