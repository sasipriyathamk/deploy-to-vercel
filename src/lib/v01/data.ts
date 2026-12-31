import {LEGACY_COHORT_CAP,legacyFeedLimit,legacyMinConf,legacySearch,legacySearchMatch} from "@/lib/ui/legacy-feed-scope";
import {loadRecentSelectedBuyerLabels} from "./feed-buy-evidence";
import { atLockGMGN } from "@/lib/conf80/integrity";
/**
 * Pipzo V0.1 data access layer.
 * - Reads existing Keel tables (public.*) strictly read-only.
 * - Reads/writes ONLY pipzo.selected_wallets and pipzo.ai_verdicts.
 * - Token feed includes ONLY tokens bought by enabled wallets in pipzo.selected_wallets,
 *   while enriching each token with all-wallet Keel intel (multi_intel, smart/KOL, locks, pro alerts).
 */
import {current,fillPage} from "../ui/ownership.mjs";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { INTEL_MAX_MCAP_USD, INTEL_MIN_CONF, INTEL_MIN_MCAP_USD } from "@/lib/intel/gate";
import { DEAD_MC_USD } from "@/lib/logic/lifecycle";
import { LIVE_FRESH_MS, LOSS_X, freshestMcap, loadTokenDetail } from "@/lib/ui/data";
import { loadDeepnetsReviews } from "@/lib/ui/deepnets-data";
import { loadLifecycle } from "@/lib/lifecycle/sync";
import { loadSnapshots, type SnapRow } from "@/lib/ui/snapshots";
import { loadProAlert } from "@/lib/pro-alerts/store";
import { loadPumpTheses } from "@/lib/research/pump-theses";
import { loadSocial } from "@/lib/socials/store";
import { loadSocialReport } from "@/lib/social-research/store";
import { loadTokenForecast } from "@/lib/forecast/compute-v3";
import { loadForecastForPresentation } from "@/lib/forecast/presentation-policy";
import { buildV01ForecastSignals } from "./forecast-v01";
import type {
  V01AiVerdict,
  V01AvailableWallet,
  V01DataQuality,
  V01FeedQualitySummary,
  V01FeedResponse,
  V01SelectedWallet,
  V01Stats,
  V01TokenCard,
} from "./types";

const ms = (v: unknown): number | null => asDate(v)?.getTime() ?? null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown): boolean => v === true || v === "t" || v === "true";

const FRESH_GREEN_MS = 15 * 60_000;

export function computeDataQuality(args: {
  mcap: number | null;
  priceAt: number | null;
  liqUsd: number | null;
  confidence: number | null;
  hasGmgn: boolean;
  nowMs: number;
  publicRead?: boolean;
}): V01DataQuality {
  const missingFields: string[] = [];
  if (args.mcap == null || !(args.mcap > 0)) missingFields.push("price");
  if (args.liqUsd == null || !(args.liqUsd > 0)) missingFields.push("liquidity");
  if (args.confidence == null) missingFields.push("confidence");
  if (!args.hasGmgn) missingFields.push("gmgn");

  const validClock=args.priceAt!=null&&Number.isFinite(args.priceAt)&&args.priceAt>0&&args.priceAt<=args.nowMs;
  const quoteAgeSec = args.publicRead&&!validClock?null:args.priceAt != null ? Math.max(0, Math.round((args.nowMs - args.priceAt) / 1000)) : null;
  if(args.publicRead){
    if(!validClock) return {level:"red",label:args.priceAt!=null&&args.priceAt>args.nowMs?"Invalid future quote clock":"Stored quote time unknown",quoteAgeSec:null,missingFields:[...missingFields,"valid quote clock"]};
    if(args.mcap==null||!Number.isFinite(args.mcap)||args.mcap<=0)return {level:"red",label:"Stored MC unavailable",quoteAgeSec,missingFields};
    const age=args.nowMs-args.priceAt!;
    return {level:age<=LIVE_FRESH_MS?"amber":"red",label:age<=FRESH_GREEN_MS?"Recent stored quote · unverified basis":age<=LIVE_FRESH_MS?"Aging stored quote · unverified basis":"Stale stored quote",quoteAgeSec,missingFields};
  }

  const coreMissing =
    args.mcap == null || !(args.mcap > 0) || args.liqUsd == null || !(args.liqUsd > 0) || args.confidence == null;

  if (!coreMissing && quoteAgeSec != null && quoteAgeSec * 1000 <= FRESH_GREEN_MS) {
    return {
      level: "green",
      label: args.hasGmgn ? "Live & complete" : "Live quote",
      quoteAgeSec,
      missingFields,
    };
  }
  if (args.mcap != null && args.mcap > 0 && quoteAgeSec != null && quoteAgeSec * 1000 <= LIVE_FRESH_MS) {
    return {
      level: "amber",
      label: coreMissing ? "Partial metrics" : "Aging quote",
      quoteAgeSec,
      missingFields,
    };
  }
  return {
    level: "red",
    label: args.mcap == null || !(args.mcap > 0) ? "Unpriced" : "Stale quote",
    quoteAgeSec,
    missingFields,
  };
}

export async function loadSelectedWallets(db: AppDb,opts:{includeLegacyBuyCount?:boolean}={}): Promise<V01SelectedWallet[]> {
  const count=opts.includeLegacyBuyCount!==false;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT
      sw.address,
      sw.label,
      sw.notes,
      sw.enabled,
      sw.added_at,
      ${count?sql`(
        SELECT count(DISTINCT m.mint)::int
        FROM (
          SELECT t.mint FROM public.tokens t WHERE t.sniper_wallet = sw.address
          UNION
          SELECT r.mint FROM public.raw_events r
          WHERE r.wallet = sw.address AND r.side = 'buy' AND COALESCE(r.err, false) = false AND r.mint IS NOT NULL
        ) m
      )`:sql`NULL::int`} AS buy_mint_count
    FROM pipzo.selected_wallets sw
    ORDER BY sw.enabled DESC, sw.added_at ASC
  `));
  return rows.map((r) => ({
    address: String(r.address),
    label: String(r.label),
    notes: str(r.notes),
    enabled: bool(r.enabled),
    addedAt: ms(r.added_at) ?? Date.now(),
    ...(count?{buyMintCount:asNumber(r.buy_mint_count)??0}:{}),
  }));
}

export async function searchAvailableWallets(db: AppDb, q: string, limit = 30): Promise<V01AvailableWallet[]> {
  const term = q.trim();
  const safeLimit = Math.max(1, Math.min(60, limit));
  const pattern = term ? "%" + term.replace(/[%_\\]/g, "\\$&") + "%" : null;
  const rows = asRows<Record<string, unknown>>(
    pattern
      ? await db.execute(sql`
          SELECT w.address, w.label, w.enabled, w.last_ingest_at, (sw.address IS NOT NULL AND sw.enabled) AS selected
          FROM public.wallets w
          LEFT JOIN pipzo.selected_wallets sw ON sw.address = w.address
          WHERE w.label ILIKE ${pattern} OR w.address ILIKE ${pattern}
          ORDER BY (sw.address IS NOT NULL AND sw.enabled) DESC, w.enabled DESC, w.last_ingest_at DESC NULLS LAST, w.label ASC
          LIMIT ${safeLimit}
        `)
      : await db.execute(sql`
          SELECT w.address, w.label, w.enabled, w.last_ingest_at, (sw.address IS NOT NULL AND sw.enabled) AS selected
          FROM public.wallets w
          LEFT JOIN pipzo.selected_wallets sw ON sw.address = w.address
          WHERE w.enabled = true OR sw.address IS NOT NULL
          ORDER BY (sw.address IS NOT NULL AND sw.enabled) DESC, w.last_ingest_at DESC NULLS LAST, w.label ASC
          LIMIT ${safeLimit}
        `),
  );
  return rows.map((r) => ({
    address: String(r.address),
    label: String(r.label),
    enabled: bool(r.enabled),
    lastIngestAt: ms(r.last_ingest_at),
    selected: bool(r.selected),
  }));
}

export async function upsertSelectedWallet(
  db: AppDb,
  address: string,
  label?: string | null,
  notes?: string | null,
): Promise<V01SelectedWallet> {
  let finalLabel = label?.trim() || "";
  if (!finalLabel) {
    const existing = asRows<{ label: string }>(await db.execute(sql`
      SELECT label FROM public.wallets WHERE address = ${address} LIMIT 1
    `));
    finalLabel = existing[0]?.label?.trim() || address.slice(0, 6) + "…" + address.slice(-4);
  }
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    INSERT INTO pipzo.selected_wallets (address, label, notes, enabled, updated_at)
    VALUES (${address}, ${finalLabel}, ${notes?.trim() || null}, true, now())
    ON CONFLICT (address) DO UPDATE
      SET label = EXCLUDED.label,
          notes = COALESCE(EXCLUDED.notes, pipzo.selected_wallets.notes),
          enabled = true,
          updated_at = now()
    RETURNING address, label, notes, enabled, added_at
  `));
  const r = rows[0]!;
  return {
    address: String(r.address),
    label: String(r.label),
    notes: str(r.notes),
    enabled: bool(r.enabled),
    addedAt: ms(r.added_at) ?? Date.now(),
  };
}

export async function setSelectedWalletEnabled(db: AppDb, address: string, enabled: boolean): Promise<boolean> {
  const rows = asRows<{ address: string }>(await db.execute(sql`
    UPDATE pipzo.selected_wallets
    SET enabled = ${enabled}, updated_at = now()
    WHERE address = ${address}
    RETURNING address
  `));
  return rows.length > 0;
}

export async function removeSelectedWallet(db: AppDb, address: string): Promise<boolean> {
  const rows = asRows<{ address: string }>(await db.execute(sql`
    DELETE FROM pipzo.selected_wallets WHERE address = ${address} RETURNING address
  `));
  return rows.length > 0;
}

function emptyStats(): V01Stats {
  return {
    totalTracked: 0, above5k: 0, below5k: 0, unpriced: 0,
    lockedCount: 0, runningCount: 0, intelCount: 0,
    winCount: 0, lossCount: 0, resolvedCount: 0, winRatePct: null,
    hit2xCount: 0, hit3xCount: 0, hit5xCount: 0,
    medianPeakX: null, bestPeakX: null, bestMint: null, bestSymbol: null,
  };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}

export type V01FeedOptions = {
  tab?: "active" | "locked" | "intel" | "below5k";
  q?: string;
  minConf?: number;
  freshOnly?: boolean;
  limit?: number;
  /** Public feeds are stored-only; explicit internal capture may enrich ownership. */
  readOnly?: boolean;
};

export async function loadV01Feed(db: AppDb, opts: V01FeedOptions = {}): Promise<V01FeedResponse> {
  const nowMs = Date.now();
  const tab = opts.tab ?? "active";
  const internal=opts.readOnly===false;
  const q = internal?(opts.q??"").trim().toLowerCase():legacySearch(opts.q);
  const minConf = internal?(Number.isFinite(opts.minConf)?Math.max(0,Number(opts.minConf)):0):legacyMinConf(opts.minConf);
  const freshOnly = Boolean(opts.freshOnly);
  const limit = internal?Math.max(10,Math.min(200,opts.limit??80)):legacyFeedLimit(opts.limit);

  const selectedWallets = await loadSelectedWallets(db,{includeLegacyBuyCount:internal});
  const enabledAddrs = selectedWallets.filter((w) => w.enabled).map((w) => w.address);

  if (enabledAddrs.length === 0) {
    return {
      generatedAt: nowMs,
      selectedWallets,
      stats: emptyStats(),
      quality: { level: "amber", fresh15m: 0, fresh2h: 0, staleOrMissing: 0, totalActive: 0, freshPct: 0 },
      running: [],
      items: [],
      totalMatching: 0,
      ...(!internal?{scope:{sampled:0,cap:LEGACY_COHORT_CAP,capped:false,asOf:nowMs}}:{}),
      tab,
    };
  }

  const labelByAddr = new Map(selectedWallets.map((w) => [w.address, w.label]));

  const sampleRows = asRows<Record<string, unknown>>(await db.execute(sql`
    ${internal?sql`WITH sel AS (
      SELECT address, label FROM pipzo.selected_wallets WHERE enabled = true
    ),
    matched_buys AS (
      SELECT
        r.mint,
        r.wallet,
        COALESCE(r.block_time, r.ingested_at) AS buy_at,
        ABS(COALESCE(r.sol_delta, 0)) AS sol
      FROM public.raw_events r
      WHERE r.side = 'buy'
        AND COALESCE(r.err, false) = false
        AND r.mint IS NOT NULL
        AND r.wallet IN (SELECT address FROM sel)
        AND r.mint IN (SELECT mint FROM pipzo.tokens)
    ),
    buyers_agg AS (
      SELECT
        mint,
        jsonb_agg(
          jsonb_build_object(
            'wallet', wallet,
            'at', extract(epoch from first_at) * 1000,
            'sol', total_sol
          ) ORDER BY first_at ASC NULLS LAST
        ) AS selected_buyers
      FROM (
        SELECT mint, wallet, min(buy_at) AS first_at, NULLIF(sum(COALESCE(sol, 0)), 0) AS total_sol
        FROM matched_buys
        GROUP BY mint, wallet
      ) b
      GROUP BY mint
    )`:sql`WITH sample AS MATERIALIZED (SELECT p.* FROM pipzo.tokens p JOIN public.tokens t ON t.mint=p.mint ORDER BY COALESCE(p.locked_at,p.first_buy_at) DESC NULLS LAST,p.mint LIMIT ${LEGACY_COHORT_CAP+1})`}
    SELECT
      t.mint, t.symbol, t.name, t.image_url, t.first_seen_at, t.first_seen_mcap_usd,
      t.confidence, t.status, t.graduated, t.ath_mcap_usd, t.pair_created_at,
      p.last_mcap_usd AS tok_mcap, p.price_at AS tok_at, p.last_liq_usd, t.last_vol_h1,
      t.gmgn_at, t.gmgn,
      p.locked_at, p.entry_confidence, p.entry_mcap_usd AS lock_entry,
      p.peak_mcap_usd AS lock_peak, p.last_mcap_usd AS lock_cur,
      p.hit_2x_at AS lock_hit2x, false AS lock_relock, c.pre_graduation,
      p.entry_momentum, CASE WHEN ${sql.raw(atLockGMGN)} AND c.entry_gmgn_at BETWEEN p.locked_at - interval '15 minutes' AND p.locked_at THEN c.entry_safety END AS entry_safety, CASE WHEN ${sql.raw(atLockGMGN)} AND c.entry_gmgn_at BETWEEN p.locked_at - interval '15 minutes' AND p.locked_at THEN c.entry_flow END AS entry_flow,
      p.waited_lock,
      p.first_buy_at, p.first_buy_mcap_usd, p.ready_at, p.ready_reason,
      ie.entry_at AS intel_at, ie.entry_mcap_usd AS intel_entry, ie.entry_source AS intel_source,
      COALESCE(mi.wallet_count, 0)::int AS intel_wallet_count,
      NULL::float8 AS live_mcap, NULL::timestamptz AS live_at, NULL::float8 AS live_liq, NULL::float8 AS intel_peak,
      ${internal?sql`ba.selected_buyers`:sql`NULL::jsonb AS selected_buyers`}, p.first_buy_at AS last_selected_buy_at
    FROM ${internal?sql`pipzo.tokens`:sql`sample`} p
    JOIN public.tokens t ON t.mint = p.mint
    ${internal?sql`LEFT JOIN buyers_agg ba ON ba.mint = p.mint`:sql``}
    LEFT JOIN public.conf80_locks c ON c.mint = t.mint
    LEFT JOIN public.multi_intel mi ON mi.mint = t.mint
    LEFT JOIN LATERAL (
      SELECT e.entry_at, e.entry_mcap_usd, e.entry_source
      FROM public.intel_entries e
      LEFT JOIN public.multi_intel m ON m.mint = e.mint
      WHERE e.mint = t.mint
        AND e.excluded_at IS NULL
        AND (e.snapshot->>'conf')::float8 >= ${INTEL_MIN_CONF}
        AND (e.entry_source = 'lock' OR m.wallet_count >= 2)
      ORDER BY e.entry_at DESC
      LIMIT 1
    ) ie ON true
    ORDER BY COALESCE(p.locked_at, p.first_buy_at) DESC NULLS LAST${internal?sql``:sql`,p.mint`}
    LIMIT ${internal?LEGACY_COHORT_CAP:LEGACY_COHORT_CAP+1}
  `));
  const rows=internal?sampleRows:sampleRows.slice(0,LEGACY_COHORT_CAP);
  const scope={sampled:rows.length,cap:LEGACY_COHORT_CAP,capped:sampleRows.length>LEGACY_COHORT_CAP,asOf:nowMs};

  const allMints = rows.map((r) => String(r.mint));
  const deepnetsMap = allMints.length ? await loadDeepnetsReviews(db, allMints).catch(() => ({} as Record<string, { status: string }>)) : ({} as Record<string, { status: string }>);

  const cards: V01TokenCard[] = rows.map((r) => {
    const mint = String(r.mint);
    const gmgn = asJson<Record<string, unknown>>(r.gmgn);
    // Pipzo uses ONLY its own dedicated poll for current MC (never Keel's quote).
    const nowQuote = { mc: asNumber(r.tok_mcap), at: ms(r.tok_at) };
    if(!internal&&nowQuote.at!=null&&nowQuote.at>nowMs)nowQuote.mc=null;
    const liqUsd = asNumber(r.last_liq_usd) ?? asNumber(gmgn?.liqUsd);
    const conf = asNumber(r.confidence);

    const lockAt = ms(r.locked_at);
    const lock =
      lockAt != null
        ? {
            at: lockAt,
            conf: asNumber(r.entry_confidence) ?? 0,
            entry: asNumber(r.lock_entry),
            peak: asNumber(r.lock_peak),
            hit2x: r.lock_hit2x != null,
            relock: bool(r.lock_relock),
            entryMomentum: asNumber(r.entry_momentum),
            entrySafety: asNumber(r.entry_safety),
            entryFlow: asNumber(r.entry_flow),
            waitedLock: bool(r.waited_lock),
          }
        : null;

    const intelWalletCount = asNumber(r.intel_wallet_count) ?? 0;
    const intelAt = ms(r.intel_at);
    const intel =
      intelAt != null
        ? {
            at: intelAt,
            entry: asNumber(r.intel_entry),
            source: str(r.intel_source),
            walletCount: intelWalletCount,
          }
        : null;

    const seenMc = asNumber(r.first_buy_mcap_usd);
    let basis: V01TokenCard["basis"] = null;
    let baseMcap: number | null = null;
    let peakMc: number | null = null;
    if (lock) {
      basis = "lock";
      baseMcap = lock.entry != null && lock.entry > 0 ? lock.entry : null;
      peakMc = lock.peak;
    } else if (seenMc && seenMc > 0) {
      basis = "seen";
      baseMcap = seenMc;
      peakMc = null;
    }

    const nowX = baseMcap && nowQuote.mc != null ? nowQuote.mc / baseMcap : null;
    const rawPeakX = baseMcap && peakMc != null ? peakMc / baseMcap : null;
    const peakX = rawPeakX != null && nowX != null ? Math.max(rawPeakX, nowX) : rawPeakX ?? nowX;

    const below5k = nowQuote.mc != null && nowQuote.mc > 0 && nowQuote.mc < DEAD_MC_USD;
    const quoteFresh2h =
      nowQuote.at != null && nowMs - nowQuote.at <= LIVE_FRESH_MS && nowQuote.at <= nowMs + (internal?60_000:0);

    const lockBandOk =
      lock == null ||
      (lock.entry != null &&
        lock.entry >= INTEL_MIN_MCAP_USD &&
        lock.entry <= INTEL_MAX_MCAP_USD &&
        !lock.relock);
    const running =
      !below5k &&
      nowQuote.mc != null &&
      nowQuote.mc >= DEAD_MC_USD &&
      quoteFresh2h &&
      nowX != null &&
      nowX > 1.0 &&
      lockBandOk;

    const pairCreatedRaw = ms(r.pair_created_at);
    const gmgnCreatedSec = asNumber(gmgn?.createdAt);
    const gmgnCreatedMs =
      gmgnCreatedSec != null && gmgnCreatedSec > 1_000_000_000
        ? gmgnCreatedSec > 1e12
          ? gmgnCreatedSec
          : gmgnCreatedSec * 1000
        : null;
    const pairCreatedAt = pairCreatedRaw ?? gmgnCreatedMs;

    const rawBuyers = asJson<{ wallet: string; at: number | null; sol: number | null }[]>(r.selected_buyers) ?? [];
    const selectedBuyers = rawBuyers.map((b) => ({
      wallet: b.wallet,
      label: labelByAddr.get(b.wallet) ?? b.wallet.slice(0, 4) + "…" + b.wallet.slice(-4),
      at: b.at != null && Number.isFinite(b.at) ? b.at : null,
      sol: b.sol != null && Number.isFinite(b.sol) ? b.sol : null,
    }));

    const dnReview = deepnetsMap[mint];
    const deepnetsVerdict = dnReview?.status ?? null;

    const quality = computeDataQuality({
      mcap: nowQuote.mc,
      priceAt: nowQuote.at,
      liqUsd,
      confidence: conf,
      hasGmgn: gmgn != null,
      nowMs, publicRead:!internal,
    });

    return {
      mint,
      symbol: str(r.symbol) ?? mint.slice(0, 6),
      name: str(r.name),
      image: str(r.image_url),
      seenAt: ms(r.first_seen_at),
      pairCreatedAt,
      mcap: nowQuote.mc,
      priceAt: nowQuote.at,
      liqUsd,
      volH1: asNumber(r.last_vol_h1) ?? asNumber(gmgn?.volume1h),
      confidence: conf,
      status: str(r.status) ?? "watching",
      graduated: bool(r.graduated),
      preGrad: bool(r.pre_graduation),
      below5k,
      running,
      lock,
      intel,
      basis,
      baseMcap,
      nowX,
      peakX,
      smartCount: asNumber(gmgn?.smartDegen),
      kolCount: asNumber(gmgn?.renowned),
      ...current(gmgn,r.gmgn_at),
      deepnetsVerdict,
      selectedBuyers,
      quality,
    };
  });

  let above5k = 0;
  let below5kCount = 0;
  let unpriced = 0;
  let lockedCount = 0;
  let intelCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let hit2xCount = 0;
  let hit3xCount = 0;
  let hit5xCount = 0;
  const peakXs: number[] = [];
  let bestPeakX: number | null = null;
  let bestMint: string | null = null;
  let bestSymbol: string | null = null;
  let fresh15m = 0;
  let fresh2h = 0;
  let staleOrMissing = 0;

  for (const c of cards) {
    if (c.mcap == null || !(c.mcap > 0)) unpriced++;
    else if (c.below5k) below5kCount++;
    else {
      above5k++;
      if (internal?c.quality.level === "green":c.quality.quoteAgeSec!=null&&c.quality.quoteAgeSec*1000<=FRESH_GREEN_MS) fresh15m++;
      else if (c.quality.level === "amber") fresh2h++;
      else staleOrMissing++;
    }
    if (c.lock) lockedCount++;
    if (c.intel) intelCount++;

    const isWin = (c.lock?.hit2x ?? false) || (c.peakX != null && c.peakX >= 2.0);
    const isLoss = !isWin && (c.below5k || (c.nowX != null && c.nowX <= LOSS_X));
    if (isWin) winCount++;
    else if (isLoss) lossCount++;

    if (isWin) hit2xCount++;
    if (c.peakX != null && c.peakX >= 3.0) hit3xCount++;
    if (c.peakX != null && c.peakX >= 5.0) hit5xCount++;

    if (c.peakX != null && Number.isFinite(c.peakX) && c.peakX > 0) {
      peakXs.push(c.peakX);
      if (bestPeakX == null || c.peakX > bestPeakX) {
        bestPeakX = c.peakX;
        bestMint = c.mint;
        bestSymbol = c.symbol;
      }
    }
  }

  const running = cards
    .filter((c) => c.running)
    .sort((a, b) => (b.nowX ?? 0) - (a.nowX ?? 0))
    .slice(0, 24);

  const resolvedCount = winCount + lossCount;
  const stats: V01Stats = {
    totalTracked: cards.length,
    above5k,
    below5k: below5kCount,
    unpriced,
    lockedCount,
    runningCount: running.length,
    intelCount,
    winCount,
    lossCount,
    resolvedCount,
    winRatePct: resolvedCount > 0 ? Math.round((winCount / resolvedCount) * 1000) / 10 : null,
    hit2xCount,
    hit3xCount,
    hit5xCount,
    medianPeakX: median(peakXs),
    bestPeakX,
    bestMint,
    bestSymbol,
  };

  const totalActive = above5k;
  const freshPct = totalActive > 0 ? Math.round((fresh15m / totalActive) * 100) : 0;
  const qualitySummary: V01FeedQualitySummary = {
    level: totalActive === 0 ? "amber" : freshPct >= 60 ? (internal?"green":"amber") : freshPct >= 30 ? "amber" : "red",
    fresh15m,
    fresh2h,
    staleOrMissing,
    totalActive,
    freshPct,
  };

  let filtered = cards.filter((c) => {
    if (tab === "below5k") return c.below5k;
    if (c.below5k) return false;
    if (tab === "locked" && !c.lock) return false;
    if (tab === "intel" && !c.intel) return false;
    return true;
  });

  if (minConf > 0) {
    filtered = filtered.filter((c) => (c.lock?.conf ?? c.confidence ?? 0) >= minConf);
  }
  if (freshOnly && tab !== "below5k") {
    filtered = filtered.filter((c) => c.quality.level === "green" || c.quality.level === "amber");
  }
  if (q) {
    filtered = filtered.filter(
      (c) => internal?(c.symbol.toLowerCase().includes(q)||(c.name?.toLowerCase().includes(q)??false)||c.mint.toLowerCase().includes(q)):legacySearchMatch(c,q),
    );
  }

  const page=filtered.slice(0,limit);
  if (internal) await fillPage(page);
  else {const evidence=await loadRecentSelectedBuyerLabels(db,[...new Set([...running,...page].map(c=>c.mint))],nowMs);for(const card of [...running,...page]){const e=evidence.get(card.mint);if(e){card.selectedBuyers=e.rows;card.selectedBuyerScope=e.scope;}}}
  return {
    generatedAt: nowMs,
    selectedWallets,
    stats,
    quality: qualitySummary,
    running,
    items: page,
    totalMatching: filtered.length,
    ...(!internal?{scope}:{}),
    tab,
  };
}

export async function loadV01Verdicts(db: AppDb, mint: string, limit = 10): Promise<V01AiVerdict[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT id, mint, created_at, trigger, model, verdict, conviction, summary, story_arc,
           bull_points, risk_flags, next_watch, snapshot_count, latest_snapshot_at,
           mcap_at_verdict, prompt_tokens, completion_tokens, cost_usd
    FROM pipzo.ai_verdicts
    WHERE mint = ${mint}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `));
  return rows.map((r) => ({
    id: Number(r.id),
    mint: String(r.mint),
    createdAt: ms(r.created_at) ?? Date.now(),
    trigger: String(r.trigger ?? "initial"),
    model: String(r.model ?? ""),
    verdict: (["STRONG", "WATCH", "CAUTIOUS", "AVOID"].includes(String(r.verdict))
      ? String(r.verdict)
      : "WATCH") as V01AiVerdict["verdict"],
    conviction: asNumber(r.conviction),
    summary: String(r.summary ?? ""),
    storyArc: str(r.story_arc),
    bullPoints: asJson<string[]>(r.bull_points) ?? [],
    riskFlags: asJson<string[]>(r.risk_flags) ?? [],
    nextWatch: str(r.next_watch),
    snapshotCount: asNumber(r.snapshot_count) ?? 0,
    latestSnapshotAt: ms(r.latest_snapshot_at),
    mcapAtVerdict: asNumber(r.mcap_at_verdict),
    promptTokens: asNumber(r.prompt_tokens),
    completionTokens: asNumber(r.completion_tokens),
    costUsd: asNumber(r.cost_usd),
  }));
}

export async function loadV01TokenDetail(db: AppDb, mint: string, opts: { readOnly?: boolean; publicPresentation?: boolean } = {}) {
  const nowMs = Date.now();
  const publicRead=opts.readOnly!==false;
  const [
    detail,
    life,
    snaps,
    proAlert,
    pumpTheses,
    social,
    socialReport,
    verdicts,
    extraRes,
    selectedBuyersRes,
    deepnetsMap,
  ] = await Promise.all([
    loadTokenDetail(db, mint, true, !publicRead, !publicRead),
    loadLifecycle(db, mint),
    loadSnapshots(db, mint).catch(() => [] as SnapRow[]),
    loadProAlert(db, mint).catch(() => null),
    loadPumpTheses(db, mint).catch(() => ({
      status: "unavailable" as const,
      attemptedAt: null,
      savedAt: null,
      cost: null,
      items: [],
    })),
    loadSocial(db, mint).catch(() => null),
    loadSocialReport(db, mint).catch(() => null),
    loadV01Verdicts(db, mint, 10),
    db.execute(sql`
      SELECT
        t.pair_created_at,
        t.gmgn,
        COALESCE(p.entry_momentum, CASE WHEN ${sql.raw(atLockGMGN)} AND c.entry_gmgn_at BETWEEN p.locked_at - interval '15 minutes' AND p.locked_at THEN c.entry_momentum END) AS entry_momentum,
        CASE WHEN ${sql.raw(atLockGMGN)} AND c.entry_gmgn_at BETWEEN p.locked_at - interval '15 minutes' AND p.locked_at THEN c.entry_safety END AS entry_safety,
        CASE WHEN ${sql.raw(atLockGMGN)} AND c.entry_gmgn_at BETWEEN p.locked_at - interval '15 minutes' AND p.locked_at THEN c.entry_flow END AS entry_flow,
        COALESCE(p.waited_lock, false) AS waited_lock,
        p.mint AS pipzo_mint, p.first_buy_at, p.first_buy_mcap_usd, p.locked_at AS p_locked_at,
        p.entry_mcap_usd AS p_entry_mc, p.entry_confidence AS p_entry_conf, p.peak_mcap_usd AS p_peak_mc,
        p.hit_2x_at AS p_hit2x, p.last_mcap_usd AS p_mcap, p.price_at AS p_price_at, p.last_liq_usd AS p_liq,
        p.ready_reason,
        COALESCE(mi.wallet_count, 0)::int AS intel_wallet_count
      FROM public.tokens t
      LEFT JOIN pipzo.tokens p ON p.mint = t.mint
      LEFT JOIN public.conf80_locks c ON c.mint = t.mint
      LEFT JOIN public.multi_intel mi ON mi.mint = t.mint
      WHERE t.mint = ${mint}
      LIMIT 1
    `),
    publicRead?loadRecentSelectedBuyerLabels(db,[mint],nowMs):db.execute(sql`
      SELECT sw.address AS wallet, sw.label, min(b.buy_at) AS first_at, NULLIF(sum(COALESCE(b.sol, 0)), 0) AS total_sol
      FROM pipzo.selected_wallets sw
      JOIN (
        SELECT t.sniper_wallet AS wallet, t.sniper_buy_at AS buy_at, t.sniper_buy_sol AS sol
        FROM public.tokens t WHERE t.mint = ${mint}
        UNION ALL
        SELECT r.wallet, COALESCE(r.block_time, r.ingested_at) AS buy_at, ABS(COALESCE(r.sol_delta, 0)) AS sol
        FROM public.raw_events r
        WHERE r.mint = ${mint} AND r.side = 'buy' AND COALESCE(r.err, false) = false
      ) b ON b.wallet = sw.address
      WHERE sw.enabled = true
      GROUP BY sw.address, sw.label
      ORDER BY first_at ASC NULLS LAST
    `),
    loadDeepnetsReviews(db, [mint]).catch(() => ({} as Record<string, { status: string }>)),
  ]);

  if (!detail) return null;

  const t = detail.item;
  const own = asRows<Record<string, unknown>>(extraRes)[0] ?? {};
  const inPipzo = own.pipzo_mint != null;
  // Overlay Pipzo's OWN entry/lock/quote so the V0.1 page never shows Keel's entry as ours.
  const pLockAt = ms(own.p_locked_at);
  t.lock = pLockAt != null ? {
    at: pLockAt,
    conf: asNumber(own.p_entry_conf) ?? 0,
    entry: asNumber(own.p_entry_mc),
    peak: asNumber(own.p_peak_mc),
    hit2x: own.p_hit2x != null,
    relock: false,
  } : null;
  t.mcap = asNumber(own.p_mcap);
  t.priceAt = ms(own.p_price_at);
  if(publicRead&&t.priceAt!=null&&t.priceAt>nowMs)t.mcap=null;
  const ownBase = t.lock?.entry && t.lock.entry > 0 ? t.lock.entry : asNumber(own.first_buy_mcap_usd);
  t.basis = t.lock ? "lock" : ownBase ? "seen" : null;
  t.baseMcap = ownBase ?? null;
  t.nowX = ownBase && t.mcap != null ? t.mcap / ownBase : null;
  const pPeak = asNumber(own.p_peak_mc);
  const pk = t.lock && ownBase && pPeak != null ? pPeak / ownBase : null;
  t.peakX = pk != null && t.nowX != null ? Math.max(pk, t.nowX) : pk ?? t.nowX;
  if (asNumber(own.p_liq) != null) detail.liq = asNumber(own.p_liq);
  const forecast = await loadForecastForPresentation(opts.publicPresentation===true,()=>loadTokenForecast(db, mint, t.lock?.at ?? null, detail.chart)).catch(() => null);

  const extra = own;
  const gmgn = asJson<Record<string, unknown>>(extra.gmgn);
  const pairCreatedRaw = ms(extra.pair_created_at);
  const gmgnCreatedSec = asNumber(gmgn?.createdAt);
  const gmgnCreatedMs =
    gmgnCreatedSec != null && gmgnCreatedSec > 1_000_000_000
      ? gmgnCreatedSec > 1e12
        ? gmgnCreatedSec
        : gmgnCreatedSec * 1000
      : null;

  const entryMomentum = asNumber(extra.entry_momentum) ?? (pLockAt == null ? asNumber(gmgn?.momentum) : null);
  const intelWalletCount = asNumber(extra.intel_wallet_count) ?? 0;
  const waitedLock = bool(extra.waited_lock);

  const rawDrop70_6h = forecast?.risk6h?.pDrop70 != null ? forecast.risk6h.pDrop70 * 100 : null;

  const v01Signals = buildV01ForecastSignals({
    pairCreatedAtMs: pairCreatedRaw ?? gmgnCreatedMs,
    lockAtMs: t.lock?.at ?? null,
    nowMs,
    entryMomentum,
    entryMcapUsd: t.lock?.entry ?? t.baseMcap ?? t.mcap,
    intelWalletCount,
    waitedLock,
    rawForecastDrop70Pct6h: rawDrop70_6h,
  });

  const quality = computeDataQuality({
    mcap: t.mcap,
    priceAt: t.priceAt,
    liqUsd: detail.liq,
    confidence: t.confidence,
    hasGmgn: gmgn != null,
    nowMs, publicRead,
  });

  const allMilestones = (life?.milestones ?? [])
    .filter(m=>!publicRead||Number.isFinite(Date.parse(m.at))&&Date.parse(m.at)<=nowMs)
    .slice()
    .reverse()
    .map((m) => ({
      ...m,
      toNowPct:
        t.mcap != null && m.mcapUsd != null && m.mcapUsd > 0 ? (t.mcap / m.mcapUsd - 1) * 100 : null,
    }));

  const publicBuyerEvidence=publicRead&&selectedBuyersRes instanceof Map?selectedBuyersRes.get(mint):null;
  const selectedBuyers = publicRead?(publicBuyerEvidence?.rows??[]):asRows<Record<string, unknown>>(selectedBuyersRes).map((r) => ({
    wallet: String(r.wallet),
    label: String(r.label),
    at: ms(r.first_at),
    sol: asNumber(r.total_sol),
  }));

  const dnReview = deepnetsMap[mint];

  return {
    generatedAt: nowMs,
    detail,
    life,
    allMilestones,
    snaps:publicRead?snaps.filter(s=>typeof s.at==="number"&&s.at>0&&s.at<=nowMs):snaps,
    proAlert,
    pumpTheses,
    social,
    socialReport,
    forecast,
    v01Signals,
    verdicts,
    quality,
    selectedBuyers,
    ...(publicRead?{selectedBuyerScope:publicBuyerEvidence?.scope??{available:false,sampleN:null,capped:false,days:30,cap:500,asOf:nowMs},marketBasis:"stored_legacy_unverified" as const,gainStatus:"legacy_unvalidated" as const}:{}),
    smartCount: asNumber(gmgn?.smartDegen),
    kolCount: asNumber(gmgn?.renowned),
    intelWalletCount,
    waitedLock,
    deepnetsVerdict: dnReview?.status ?? null,
    below5k: t.mcap != null && t.mcap > 0 && t.mcap < DEAD_MC_USD,
    inPipzo,
    pipzoFirstBuyAt: ms(own.first_buy_at),
    pipzoFirstBuyMc: asNumber(own.first_buy_mcap_usd),
    pipzoReadyReason: str(own.ready_reason),
  };
}
