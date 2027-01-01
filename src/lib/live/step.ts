import {captureEntryObservations} from "@/lib/signals/observation";
import { canonicalMarketClockFence } from "@/lib/db/market-cas";
import { marketReceiptPatch, trueMarketCap } from "@/lib/logic/market-receipt.mjs";
import { PSEUDO_DEX } from "@/lib/market-fallback";
import { orderPriceTargets } from "./price-order";
import { captureResearchQuotes } from "@/lib/research/collection";
import { recordSamples, type Observation } from "../degen/record";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { refreshLockStats } from "@/lib/conf80/book";
import { positive, resolveGain, updateAth } from "@/lib/logic/gains";
import { RateLimitError, getDexSnapshots } from "@/lib/market";
import { fetchPoolOhlcv, peakSince } from "@/lib/live/ohlcv";

/**
 * Live prices and OHLCV-based peaks. Free APIs only: DexScreener (batched, price) and GeckoTerminal
 * (candle highs). No Helius, no gates, no scoring: it only moves price/MC/gain/peak fields.
 *
 * Universe: Conf80 locks from the last 7d, bounded lock revisits through day 90, plus watching tokens alerted in the last 24h.
 * Peak = max candle high since the anchor (lock time for lock peaks, entry/first-alert time for token ATH).
 * Peaks only ever rise (GREATEST / `>` guards in every write).
 */

export type LiveOptions = {
  /** Only these mints (e.g. the page being viewed). Default: the whole universe. */
  mints?: string[];
  /** Max GeckoTerminal calls this run (free tier ~30/min; the shared gate allows 10/min). */
  maxOhlcv?: number;
  deadline?: number;
  priceDeadline?: number;
  /** Skip the candle phase (cheap path used inside page requests). */
  priceOnly?: boolean;
  /** Ignore the per-token re-check interval (backfill). */
  force?: boolean;
  now?: Date;
  /** Called after price writes before optional candle work. */
  afterPrices?: () => Promise<void>;
};

export type LiveRun = {
  targets: number;
  priced: number;
  ohlcvCalls: number;
  peaksRaised: number;
  noPool: number;
  rateLimited: boolean;
  errors: number;
};

type Target = {
  mint: string;
  rowRevision?:string;
  anchorAt: Date;
  entryAnchorAt: Date;
  lockedAt: Date | null;
  radarAt: Date | null;
  freshKey: string | null;
  anchorPrice: number | null;
  anchorMcap: number | null;
  gainPct: number | null;
  gainBasis: string | null;
  athPrice: number | null;
  athMcap: number | null;
  athAt: Date | null;
  pool: string | null;
  status: string | null;
  lastCandleAt: Date | null;
  high: number | null;
  highAt: Date | null;
  lockHigh: number | null;
  lockHighAt: Date | null;
  checkedAt: Date | null;
  nextTryAt: Date | null;
  researchOnly?:boolean;
  lastPrice: number | null;
  lastMcap: number | null;
  lastPricedAt: Date | null;
};

const asDate = (v: unknown): Date | null => (v ? new Date(v as string) : null);
const asNum = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Locks stay in the live universe for 7 days (older than 72h re-read candles hourly). */
export const LIVE_LOCK_WINDOW_H = 7 * 24;
export const LIVE_WATCH_WINDOW_H = 24;

export async function loadLiveTargets(db: AppDb, mints?: string[]): Promise<Target[]> {
  const filter = mints?.length ? sql`AND t.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(mints)}::jsonb))` : sql`
    AND (t.status<>'archived' OR t.archive_reason IS DISTINCT FROM 'quiet_sub5k_24h'
      OR greatest(t.price_at,t.archived_at)<now()-interval '24 hours'
      OR EXISTS(SELECT 1 FROM raw_events b JOIN wallets w ON w.address=b.wallet AND w.enabled
        WHERE b.mint=t.mint AND b.side='buy' AND NOT b.err AND greatest(b.block_time,b.ingested_at)>t.archived_at))`;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    WITH radar AS (
      SELECT mint,max(locked_at) radar_at FROM (
        SELECT mint,locked_at FROM conf80_locks
        UNION ALL SELECT mint,locked_at FROM fresh_lifecycle_entries
        UNION ALL SELECT mint,coalesce(last_locked_at,first_locked_at) FROM conf80_lock_ledger
       ) x GROUP BY mint ORDER BY max(locked_at) DESC LIMIT 600
    ), research_due AS (
      SELECT w.mint,w.reference_at FROM keel_research_watch w JOIN tokens z USING(mint)
      WHERE w.enrolled_at>=now()-interval '10 days' AND w.first_lock_present=false
        AND (z.price_at IS NULL OR z.price_at<now()-interval '15 minutes')
        AND NOT EXISTS(SELECT 1 FROM conf80_lock_ledger l WHERE l.mint=w.mint)
      ORDER BY z.price_at ASC NULLS FIRST,w.enrolled_at LIMIT 30
    )
    SELECT t.mint,t.xmin::text AS token_revision, r.radar_at, rd.reference_at research_at, t.entry_at, t.first_alert_at, t.entry_price_usd, t.entry_mcap_usd, t.first_alert_price_usd, t.first_alert_mcap_usd,
      t.gain_pct, t.gain_basis, t.ath_price_usd, t.ath_mcap_usd, t.ath_at, t.last_price_usd, t.last_mcap_usd,t.price_at,
      c.locked_at, f.locked_at::text AS fresh_key,
      p.pool_address, p.status, p.last_candle_at, p.high_usd, p.high_at, p.lock_high_usd, p.lock_high_at, p.ohlcv_checked_at, p.next_try_at
    FROM tokens t
    LEFT JOIN radar r ON r.mint=t.mint
    LEFT JOIN research_due rd ON rd.mint=t.mint
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    LEFT JOIN fresh_lifecycle_entries f ON f.mint=c.mint AND f.locked_at=c.locked_at
    LEFT JOIN price_tracker p ON p.mint = t.mint
    WHERE ((r.radar_at > now()-interval '7 days')
        OR (r.radar_at IS NOT NULL AND (t.price_at IS NULL OR t.price_at < now()-interval '15 minutes'))
        OR (c.mint IS NOT NULL AND c.locked_at > now() - make_interval(hours => ${LIVE_LOCK_WINDOW_H}))
        OR (c.locked_at > now()-interval '90 days' AND
            (t.price_at IS NULL OR t.price_at < now()-CASE WHEN c.locked_at > now()-interval '30 days' THEN interval '4 hours' ELSE interval '12 hours' END))
        OR (c.locked_at > now()-interval '30 days' AND f.mint IS NOT NULL AND
            (t.price_at IS NULL OR t.price_at < now()-interval '1 hour'))
        OR (t.status = 'watching' AND COALESCE(t.entry_at, t.first_alert_at) > now() - make_interval(hours => ${LIVE_WATCH_WINDOW_H})) OR rd.mint IS NOT NULL)
      ${filter}`));
  const out: Target[] = [];
  for (const r of rows) {
    const entryAt = asDate(r.entry_at);
    const alertAt = asDate(r.first_alert_at);
    const entryAnchorAt = entryAt ?? alertAt;
    const lockedAt = asDate(r.locked_at);
    const radarAt = asDate(r.radar_at);
    const researchAt=asDate(r.research_at);
    const anchorAt = lockedAt && entryAnchorAt ? (lockedAt < entryAnchorAt ? lockedAt : entryAnchorAt) : (lockedAt ?? entryAnchorAt ?? radarAt ?? researchAt);
    if (!anchorAt) continue;
    out.push({
      mint: String(r.mint),rowRevision:typeof r.token_revision==="string"?r.token_revision:undefined,
      anchorAt,
      entryAnchorAt: entryAnchorAt ?? lockedAt ?? radarAt ?? researchAt!,
      researchOnly:!!researchAt&&!lockedAt&&!radarAt&&(!entryAnchorAt||Date.now()-entryAnchorAt.getTime()>LIVE_WATCH_WINDOW_H*3600000),
      lockedAt, radarAt,
      // Preserve PostgreSQL microseconds. Date.toISOString() truncates this composite key.
      freshKey: typeof r.fresh_key === 'string' ? r.fresh_key : null,
      anchorPrice: entryAt ? asNum(r.entry_price_usd) : asNum(r.first_alert_price_usd),
      anchorMcap: entryAt ? asNum(r.entry_mcap_usd) : asNum(r.first_alert_mcap_usd),
      gainPct: asNum(r.gain_pct),
      gainBasis: (r.gain_basis as string | null) ?? null,
      athPrice: asNum(r.ath_price_usd),
      athMcap: asNum(r.ath_mcap_usd),
      athAt: asDate(r.ath_at),
      pool: (r.pool_address as string | null) ?? null,
      status: (r.status as string | null) ?? null,
      lastCandleAt: asDate(r.last_candle_at),
      high: asNum(r.high_usd),
      highAt: asDate(r.high_at),
      lockHigh: asNum(r.lock_high_usd),
      lockHighAt: asDate(r.lock_high_at),
      checkedAt: asDate(r.ohlcv_checked_at),
      nextTryAt: asDate(r.next_try_at),
      lastPrice: asNum(r.last_price_usd),
      lastMcap: asNum(r.last_mcap_usd),lastPricedAt:asDate(r.price_at),
    });
  }
  return out;
}

/** Target re-check interval for candles: fresh locks matter most, then older locks, then plain watchers. */
export function ohlcvIntervalMs(t: Pick<Target, "lockedAt">, now: number): number {
  if (t.lockedAt) {
    const ageH = (now - t.lockedAt.getTime()) / 3_600_000;
    return ageH < 6 ? 4 * 60_000 : ageH < 72 ? 15 * 60_000 : 60 * 60_000;
  }
  return 45 * 60_000;
}

/** Most overdue first; never-checked locks lead. */
export function orderForOhlcv(targets: Target[], now: number, force = false, poolChanged: ReadonlySet<string> = new Set()): Target[] {
  // A new pool address (curve -> graduated AMM) ends any "no pool" wait immediately.
  const due = targets.filter((t) => force || poolChanged.has(t.mint) || (!t.nextTryAt || t.nextTryAt.getTime() <= now));
  const score = (t: Target) => {
    if (!t.checkedAt) return (t.lockedAt ? 2e9 : 1e9);
    return (now - t.checkedAt.getTime()) / ohlcvIntervalMs(t, now);
  };
  return due
    .filter((t) => force || poolChanged.has(t.mint) || !t.checkedAt || now - t.checkedAt.getTime() >= ohlcvIntervalMs(t, now) * 0.8)
    .sort((a, b) => Number(poolChanged.has(b.mint)) - Number(poolChanged.has(a.mint)) || score(b) - score(a));
}

/** Pump.fun supply is a fixed 1B tokens; otherwise derive supply from the token's own MC / price. */
export function supplyOf(mint: string, mcap: number | null, price: number | null): number | null {
  if (mint.endsWith("pump")) return 1_000_000_000;
  if (positive(mcap) != null && positive(price) != null) return mcap! / price!;
  return null;
}

async function pricePhase(
  db: AppDb,
  targets: Target[],
  pools: Map<string, string>,
  deadline: number,
  now: Date,
): Promise<{ priced: number; lockMints: string[]; rateLimited: boolean }> {
  let priced = 0;
  let rateLimited = false;
  const lockMints: string[] = [];
  for (let i = 0; i < targets.length; i += 30) {
    if (Date.now() + 2_500 > deadline) break;
    const batch = targets.slice(i, i + 30);
    let snaps;
    try {
      snaps = await getDexSnapshots(db, batch.map((t) => t.mint), { freshAfter: new Date(now.getTime() - 30_000), deadline: deadline - 2_000 });
    } catch (error) {
      if (error instanceof RateLimitError) { rateLimited = true; break; }
      console.warn(`[keel] live price ${error instanceof Error ? error.message.slice(0, 100) : "failed"}`);
      continue;
    }
    const readings: Observation[] = [];
    const freshReadings: Record<string,unknown>[] = [];
    const diamondReadings: Record<string,unknown>[] = [];
    const updates: Record<string, unknown>[] = [];
    const researchReadings: Record<string,unknown>[] = [];
    const latestReadings: Record<string,unknown>[] = [];
    const identities: Record<string,unknown>[] = [];
    for (const t of batch) {
      const snap = snaps.get(t.mint);
      if (!snap) continue;
      const receipt=marketReceiptPatch(snap,t.mint);
      const price=positive(receipt.marketReceipt?.fields.price);
      const identity = {mint:t.mint,symbol:snap.symbol,name:snap.name,image:snap.imageUrl};
      if (price == null || trueMarketCap(receipt.marketReceipt)==null || !snap.observedAt) {
        if (identity.symbol || identity.name || identity.image) identities.push(identity);
        continue;
      }
      if (snap.poolAddress) pools.set(t.mint, snap.poolAddress);
      const mcap = trueMarketCap(receipt.marketReceipt);
      const observed = snap.observedAt ? new Date(snap.observedAt) : now;
      if (!Number.isFinite(observed.getTime()) || observed.getTime()>Date.now() || (t.lastPricedAt && observed<t.lastPricedAt)) continue;
      researchReadings.push({mint:t.mint,observed_at:observed.toISOString(),source:snap.source,capOrigin:snap.capOrigin,
        price,mc:mcap,liq:snap.liqUsd,vol5:snap.volM5,vol60:snap.volH1,buys:snap.buysM5,sells:snap.sellsM5,
        dex:snap.dexId,pool:snap.poolAddress,pair_created_at:snap.pairCreatedAt??null});
      const gain = resolveGain({ lastPrice: price, entryPrice: t.anchorPrice, lastMcap: mcap, entryMcap: t.anchorMcap });
      const gainPct = gain.gainPct ?? t.gainPct;
      const gainBasis = gain.gainPct != null ? gain.basis : t.gainBasis;
      const ath = updateAth({
        entryAt: t.entryAnchorAt,
        entryPriceUsd: t.anchorPrice,
        entryMcapUsd: t.anchorMcap,
        athPriceUsd: t.athPrice,
        athMcapUsd: t.athMcap,
        athAt: t.athAt,
        priceUsd: price,
        mcapUsd: mcap,
        observedAt: observed,
      });
      // Keep the snapshot clock for analytics. Only the token price uses the price source clock.
      const priceTime = snap.priceObservedAt === null ? null : new Date(snap.priceObservedAt ?? snap.observedAt);
      if (receipt.marketReceipt && priceTime && priceTime.getTime()>0 && priceTime.getTime()<=Date.now()) updates.push({
        mint: t.mint,revision:t.rowRevision??null,price, mc: receipt.marketReceipt.fields.mc, liq: receipt.marketReceipt.fields.liq, receipt:receipt.marketReceipt,buys:snap.buysM5,sells:snap.sellsM5,volume:snap.volM5, mcap_at:receipt.mcapAt?.toISOString()??null, symbol:snap.symbol,name:snap.name,image:snap.imageUrl, observed: priceTime.toISOString(),
        gain: gainPct, basis: gainBasis, high: ath.athPriceUsd, high_mc: ath.athMcapUsd,
        high_at: ath.athAt?.toISOString() ?? null, high_gain: ath.athGainPct,
        dex: snap.dexId && !PSEUDO_DEX.has(snap.dexId) ? snap.dexId : null, pairs: snap.pairCount || null,
      });
      if (t.radarAt) {
        if (snap.observedAt && mcap && observed>=t.radarAt && observed.getTime()<=Date.now()) {
          const age=observed.getTime()-t.radarAt.getTime();
          // Five minutes through day two, 15m through day seven, hourly through day 30, then 4h.
          // Absolute five-minute buckets allow variable resolution without key collision.
          const period=age<=2*86400000?300000:age<=7*86400000?900000:age<=30*86400000?3600000:14400000;
          const bucket=Math.floor(observed.getTime()/period)*period/300000;
          const quote={mint:t.mint,observed_at:observed.toISOString(),mc:mcap,
            price,liq:snap.liqUsd,vol5:snap.volM5,vol60:snap.volH1,buys:snap.buysM5,sells:snap.sellsM5};
          diamondReadings.push({...quote,bucket});
          latestReadings.push({...quote,source:snap.source,dex:snap.dexId,socials:snap.socials??null});
        }
        if (t.freshKey && t.lockedAt && snap.observedAt && observed>=t.lockedAt) freshReadings.push({mint:t.mint,locked_at:t.freshKey,observed_at:observed.toISOString(),dex:snap.dexId,pair_created_at:snap.pairCreatedAt??null,pool:snap.poolAddress,mc:mcap,price,liq:snap.liqUsd,vol5:snap.volM5,vol60:snap.volH1,buys:snap.buysM5,sells:snap.sellsM5});
      }
      if (t.lockedAt && snap.observedAt && mcap && observed > t.lockedAt && observed.getTime()-t.lockedAt.getTime() <= 125*60000) {
        readings.push({ mint:t.mint, stamp:observed.toISOString(), price, mc:mcap, liq:snap.liqUsd,
          vol5:snap.volM5, vol60:snap.volH1, buys:snap.buysM5, sells:snap.sellsM5 });
      }
    }
    if(identities.length) await db.execute(sql`UPDATE tokens t SET symbol=COALESCE(NULLIF(t.symbol,''),q.symbol),
      name=COALESCE(NULLIF(t.name,''),q.name),image_url=COALESCE(NULLIF(t.image_url,''),q.image)
      FROM jsonb_to_recordset(${JSON.stringify(identities)}::jsonb) AS q(mint text,symbol text,name text,image text)
      WHERE t.mint=q.mint
        AND (
          COALESCE(NULLIF(t.symbol,''),q.symbol) IS DISTINCT FROM t.symbol
          OR COALESCE(NULLIF(t.name,''),q.name) IS DISTINCT FROM t.name
          OR COALESCE(NULLIF(t.image_url,''),q.image) IS DISTINCT FROM t.image_url
        )`);
    // One Neon round trip per 30-token batch. A later quote always wins.
    if (updates.length) {
      const saved=asRows<{mint:string}>(await db.execute(sql`
      WITH saved AS (UPDATE tokens t SET
        symbol=COALESCE(NULLIF(t.symbol,''),u.symbol),name=COALESCE(NULLIF(t.name,''),u.name),image_url=COALESCE(NULLIF(t.image_url,''),u.image),
        last_price_usd = u.price, last_mcap_usd = u.mc,
        last_liq_usd = u.liq, price_at = u.observed, market_receipt=u.receipt,mcap_at=u.mcap_at,market_source=u.receipt->>'source',
        gain_pct = COALESCE(u.gain,t.gain_pct), gain_basis = COALESCE(u.basis,t.gain_basis),
        ath_price_usd = GREATEST(t.ath_price_usd,u.high),
        ath_mcap_usd = GREATEST(t.ath_mcap_usd,u.high_mc),
        ath_at = CASE WHEN u.high > COALESCE(t.ath_price_usd,0) THEN u.high_at ELSE t.ath_at END,
        ath_gain_pct = CASE WHEN u.high >= COALESCE(t.ath_price_usd,0)
          THEN COALESCE(u.high_gain,t.ath_gain_pct) ELSE t.ath_gain_pct END,
        dex_id = COALESCE(u.dex, t.dex_id), pair_count = COALESCE(u.pairs, t.pair_count)
      FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb)
        AS u(mint text,revision text,price float8,mc float8,liq float8,symbol text,name text,image text,observed timestamptz,gain float8,basis text,
             high float8,high_mc float8,high_at timestamptz,high_gain float8,dex text,pairs int,receipt jsonb,mcap_at timestamptz)
      WHERE t.mint=u.mint AND t.xmin::text=u.revision AND ${canonicalMarketClockFence({receipt:sql`t.market_receipt`,priceAt:sql`t.price_at`,mcapAt:sql`t.mcap_at`,incomingReceipt:sql`u.receipt`,incomingAt:sql`u.observed`})}
        AND (
          t.price_at IS NULL
          OR (t.status <> 'archived' AND u.observed > t.price_at + interval '2 minutes')
          OR COALESCE(NULLIF(t.symbol,''),u.symbol) IS DISTINCT FROM t.symbol
          OR COALESCE(NULLIF(t.name,''),u.name) IS DISTINCT FROM t.name
          OR COALESCE(NULLIF(t.image_url,''),u.image) IS DISTINCT FROM t.image_url
          OR u.price IS DISTINCT FROM t.last_price_usd
          OR COALESCE(u.mc,t.last_mcap_usd) IS DISTINCT FROM t.last_mcap_usd
          OR COALESCE(u.liq,t.last_liq_usd) IS DISTINCT FROM t.last_liq_usd
          OR COALESCE(u.gain,t.gain_pct) IS DISTINCT FROM t.gain_pct
          OR COALESCE(u.basis,t.gain_basis) IS DISTINCT FROM t.gain_basis
          OR GREATEST(t.ath_price_usd,u.high) IS DISTINCT FROM t.ath_price_usd
          OR GREATEST(t.ath_mcap_usd,u.high_mc) IS DISTINCT FROM t.ath_mcap_usd
          OR COALESCE(u.dex, t.dex_id) IS DISTINCT FROM t.dex_id
          OR COALESCE(u.pairs, t.pair_count) IS DISTINCT FROM t.pair_count
        ) RETURNING t.mint,t.confidence), captured AS (${captureEntryObservations(sql`jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS q0(mint text,receipt jsonb,buys int,sells int,volume float8)`)}) SELECT mint FROM saved`));
      priced+=saved.length;
      const applied=new Set(saved.map(r=>r.mint));
      for(const t of batch)if(t.lockedAt&&applied.has(t.mint))lockMints.push(t.mint);
    }
    if(researchReadings.length && process.env.VERCEL_ENV==="production") {
      try {
        await db.execute(sql`INSERT INTO bq_research_quotes(mint,observed_at,source,evidence)
          SELECT q->>'mint',(q->>'observed_at')::timestamptz,coalesce(q->>'source','unknown'),q
          FROM jsonb_array_elements(${JSON.stringify(researchReadings)}::jsonb) q
          JOIN tokens t ON t.mint=q->>'mint'
          CROSS JOIN bq_cohorts c LEFT JOIN conf80_lock_ledger l ON l.mint=t.mint
          WHERE c.revision='bq-research-v3' AND clock_timestamp() BETWEEN c.started_at AND c.started_at+interval '17 days'
          AND ((l.mint IS NULL AND t.status='watching' AND clock_timestamp()<c.started_at+interval '10 days')
            OR (l.first_locked_at>=c.started_at AND l.first_locked_at<c.started_at+interval '10 days'
              AND l.first_entry_mcap_usd BETWEEN 11000 AND 600000
              AND (q->>'observed_at')::timestamptz<=l.first_locked_at+interval '7 days 2 hours'))
          ON CONFLICT DO NOTHING`);
      } catch(error) { console.error("Buyer Quality research quote capture failed",error); }
    }
    if(latestReadings.length) await db.execute(sql`
      INSERT INTO diamond_latest_quotes(mint,observed_at,mc,price,liq,vol5,vol60,buys,sells,source,dex,socials)
      SELECT q.* FROM jsonb_to_recordset(${JSON.stringify(latestReadings)}::jsonb)
      AS q(mint text,observed_at timestamptz,mc float8,price float8,liq float8,vol5 float8,vol60 float8,buys int,sells int,source text,dex text,socials jsonb)
      ON CONFLICT(mint) DO UPDATE SET observed_at=excluded.observed_at,mc=excluded.mc,price=excluded.price,
        liq=excluded.liq,vol5=excluded.vol5,vol60=excluded.vol60,buys=excluded.buys,sells=excluded.sells,source=excluded.source,dex=excluded.dex,socials=excluded.socials
      WHERE diamond_latest_quotes.observed_at<=excluded.observed_at`);
    if(freshReadings.length) await db.execute(sql`
      INSERT INTO fresh_lifecycle_quotes(mint,locked_at,observed_at,source,dex,pair_created_at,pool,mc,price,liq,vol5,vol60,buys,sells)
      SELECT q.mint,q.locked_at,q.observed_at,'live_dex',q.dex,q.pair_created_at,q.pool,q.mc,q.price,q.liq,q.vol5,q.vol60,q.buys,q.sells
      FROM jsonb_to_recordset(${JSON.stringify(freshReadings)}::jsonb) AS q(mint text,locked_at timestamptz,observed_at timestamptz,dex text,pair_created_at timestamptz,pool text,mc float8,price float8,liq float8,vol5 float8,vol60 float8,buys int,sells int)
      JOIN fresh_lifecycle_entries e USING(mint,locked_at) WHERE q.observed_at >= e.locked_at ON CONFLICT DO NOTHING`);
    if(diamondReadings.length) await db.execute(sql`
      INSERT INTO diamond_market_samples(mint,bucket,observed_at,mc,price,liq,vol5,vol60,buys,sells)
      SELECT q.* FROM jsonb_to_recordset(${JSON.stringify(diamondReadings)}::jsonb)
      AS q(mint text,bucket bigint,observed_at timestamptz,mc float8,price float8,liq float8,vol5 float8,vol60 float8,buys int,sells int)
      ON CONFLICT DO NOTHING`).catch(()=>console.warn("[diamond] market sample batch skipped"));
    if(readings.length) await recordSamples(db,readings).catch(()=>console.warn("Degen sample batch skipped"));
  }
  return { priced, lockMints, rateLimited };
}

/** Write the candle highs into tokens (since entry) and conf80_locks (since lock). Returns how many rows rose. */
async function applyPeaks(db: AppDb, t: Target, high: number | null, highAt: Date | null, lockHigh: number | null, lockHighAt: Date | null): Promise<number> {
  let raised = 0;
  // A completed post-anchor candle proves a price high within its bucket, not
  // the exact instant or contemporaneous market cap. Never manufacture cap or
  // exact hit2x from current supply or a historical candle high.
  if (high != null && highAt && highAt >= t.entryAnchorAt) {
    const rows = asRows<{ mint: string }>(await db.execute(sql`UPDATE tokens SET
        ath_price_usd = ${high},
        ath_at = ${highAt.toISOString()}::timestamptz,
        ath_gain_pct = CASE
          WHEN (CASE WHEN entry_at IS NOT NULL THEN entry_price_usd ELSE first_alert_price_usd END) > 0
            THEN (${high}::float8 / (CASE WHEN entry_at IS NOT NULL THEN entry_price_usd ELSE first_alert_price_usd END) - 1) * 100
          ELSE ath_gain_pct END
      WHERE mint = ${t.mint} AND ${high}::float8 > COALESCE(ath_price_usd, 0)
        AND ${highAt.toISOString()}::timestamptz >= COALESCE(entry_at, first_alert_at)
      RETURNING mint`));
    raised += rows.length;
  }
  if (t.lockedAt && lockHigh != null && lockHighAt && lockHighAt >= t.lockedAt) {
    const rows = asRows<{ mint: string }>(await db.execute(sql`UPDATE conf80_locks SET
        peak_price_usd = ${lockHigh},
        peak_gain_pct = CASE WHEN entry_price_usd > 0 THEN (${lockHigh}::float8 / entry_price_usd - 1)*100 ELSE peak_gain_pct END,
        peak_at = ${lockHighAt.toISOString()}::timestamptz,
        peak_price_observed_at = NULL
      WHERE mint = ${t.mint} AND ${lockHigh}::float8 > COALESCE(peak_price_usd, 0)
        AND ${lockHighAt.toISOString()}::timestamptz >= locked_at
      RETURNING mint`));
    raised += rows.length;
  }
  return raised;
}

const minutes = (n: number) => n * 60_000;

async function saveTracker(db: AppDb, t: Target, patch: {
  pool: string | null; status: string; lastCandleAt: Date | null; high: number | null; highAt: Date | null;
  lockHigh: number | null; lockHighAt: Date | null; nextTryAt: Date | null; failed: boolean; note: string | null; candles: number; now: Date;
}): Promise<void> {
  await db.execute(sql`INSERT INTO price_tracker AS p (mint, pool_address, status, last_candle_at, high_usd, high_at, lock_high_usd, lock_high_at,
      ohlcv_checked_at, next_try_at, fail_count, note, candles_read)
    VALUES (${t.mint}, ${patch.pool}, ${patch.status}, ${patch.lastCandleAt?.toISOString() ?? null}, ${patch.high}, ${patch.highAt?.toISOString() ?? null},
      ${patch.lockHigh}, ${patch.lockHighAt?.toISOString() ?? null}, ${patch.now.toISOString()}, ${patch.nextTryAt?.toISOString() ?? null},
      ${patch.failed ? 1 : 0}, ${patch.note}, ${patch.candles})
    ON CONFLICT (mint) DO UPDATE SET
      pool_address = COALESCE(EXCLUDED.pool_address, p.pool_address),
      status = EXCLUDED.status,
      last_candle_at = GREATEST(p.last_candle_at, EXCLUDED.last_candle_at),
      high_at = CASE WHEN EXCLUDED.high_usd > COALESCE(p.high_usd, 0) THEN EXCLUDED.high_at ELSE p.high_at END,
      high_usd = GREATEST(p.high_usd, EXCLUDED.high_usd),
      lock_high_at = CASE WHEN EXCLUDED.lock_high_usd > COALESCE(p.lock_high_usd, 0) THEN EXCLUDED.lock_high_at ELSE p.lock_high_at END,
      lock_high_usd = GREATEST(p.lock_high_usd, EXCLUDED.lock_high_usd),
      ohlcv_checked_at = EXCLUDED.ohlcv_checked_at,
      next_try_at = EXCLUDED.next_try_at,
      fail_count = CASE WHEN EXCLUDED.fail_count > 0 THEN p.fail_count + 1 ELSE 0 END,
      note = EXCLUDED.note,
      candles_read = p.candles_read + EXCLUDED.candles_read`);
}

export async function runLiveStep(db: AppDb, opts: LiveOptions = {}): Promise<LiveRun> {
  const now = opts.now ?? new Date();
  const deadline = opts.deadline ?? Date.now() + 20_000;
  const run: LiveRun = { targets: 0, priced: 0, ohlcvCalls: 0, peaksRaised: 0, noPool: 0, rateLimited: false, errors: 0 };
  const universe=await loadLiveTargets(db,opts.mints);
  const targets=orderPriceTargets(universe,now.getTime(),LIVE_LOCK_WINDOW_H);
  run.targets = targets.length;
  if (!targets.length) { await opts.afterPrices?.(); return run; }

  const pools = new Map<string, string>();
  for (const t of targets) if (t.pool) pools.set(t.mint, t.pool);
  const price = await pricePhase(db, targets, pools, Math.min(deadline,opts.priceDeadline??deadline), now);
  run.priced = price.priced;
  run.rateLimited = price.rateLimited;
  if(process.env.VERCEL_ENV==="production"&&process.env.RESEARCH_DISABLED!=="1"&&price.priced) {
    await captureResearchQuotes(db).catch(()=>console.warn("[research] quote capture deferred to queue"));
  }
  await opts.afterPrices?.();
  if (price.lockMints.length) await refreshLockStats(db, price.lockMints);
  if (opts.priceOnly) return run;
  const maxCalls = opts.maxOhlcv ?? 5;
  const poolChanged = new Set(targets.filter((t) => t.pool && pools.get(t.mint) && pools.get(t.mint) !== t.pool).map((t) => t.mint));
  const order = orderForOhlcv(targets.filter(t=>!t.researchOnly), now.getTime(), opts.force, poolChanged);
  const touchedLocks: string[] = [];
  let consecutiveErrors = 0;
  for (const t of order) {
    if (run.ohlcvCalls >= maxCalls || Date.now() + 4_000 > deadline) break;
    const pool = pools.get(t.mint) ?? t.pool;
    if (!pool) {
      // Dex had no pair for it: try again later, don't burn a candle call.
      await saveTracker(db, t, { pool: null, status: "no_pool", lastCandleAt: null, high: null, highAt: null, lockHigh: null, lockHighAt: null,
        nextTryAt: new Date(now.getTime() + minutes(10)), failed: false, note: "no DexScreener pair", candles: 0, now });
      run.noPool += 1;
      continue;
    }
    // Resume after the newest candle already read. A lock that appeared after tracking began is re-read from the lock time once.
    let since = t.lastCandleAt ?? t.anchorAt;
    if (t.lockedAt && t.lockHigh == null && t.lockedAt < since) since = t.lockedAt;
    run.ohlcvCalls += 1;
    try {
      const res = await fetchPoolOhlcv(db, pool, t.mint, since.getTime(), now.getTime(), deadline-1_000);
      consecutiveErrors = 0;
      if ("missing" in res) {
        run.noPool += 1;
        await saveTracker(db, t, { pool, status: "no_pool", lastCandleAt: null, high: null, highAt: null, lockHigh: null, lockHighAt: null,
          nextTryAt: new Date(now.getTime() + minutes(20)), failed: false, note: "GeckoTerminal has no pool (curve-only or not indexed)", candles: 0, now });
        continue;
      }
      const { candles, request } = res;
      const entryPeak = peakSince(candles.filter(c=>c.t+request.bucketMs<=now.getTime()), t.entryAnchorAt.getTime(), request.bucketMs, { strictAfter:true });
      // Lock peak: only candles that START at/after the lock. The lock-minute candle can carry up to a minute of
      // pre-lock price; that minute is covered by the sampled lock price instead.
      const lockPeak = t.lockedAt ? peakSince(candles.filter(c=>c.t+request.bucketMs<=now.getTime()), t.lockedAt.getTime(), request.bucketMs, { strictAfter: true }) : null;
      const newest = candles.length ? new Date(candles[candles.length - 1]!.t) : null;
      await saveTracker(db, t, {
        pool, status: "ok", lastCandleAt: newest,
        high: entryPeak?.high ?? null, highAt: entryPeak ? new Date(entryPeak.at) : null,
        lockHigh: lockPeak?.high ?? null, lockHighAt: lockPeak ? new Date(lockPeak.at) : null,
        nextTryAt: candles.length ? null : new Date(now.getTime() + minutes(5)), failed: false,
        note: candles.length ? null : "no candles yet", candles: candles.length, now,
      });
      // Only the completed, strictly post-anchor candle validated this run
      // can modify a peak; the old tracker is not re-certified.
      const high=entryPeak?.high??null, highAt=entryPeak?new Date(entryPeak.at):null;
      const lockHigh=lockPeak?.high??null, lockHighAt=lockPeak?new Date(lockPeak.at):null;

      const raised = await applyPeaks(db, t, high, highAt, lockHigh, lockHighAt);
      run.peaksRaised += raised;
      if (t.lockedAt) touchedLocks.push(t.mint);
    } catch (error) {
      if (error instanceof RateLimitError) { run.rateLimited = true; break; }
      run.errors += 1;
      consecutiveErrors += 1;
      const failures = (await tracker(db, t.mint))?.fail_count ?? 0;
      await saveTracker(db, t, { pool, status: "error", lastCandleAt: null, high: null, highAt: null, lockHigh: null, lockHighAt: null,
        nextTryAt: new Date(now.getTime() + minutes(Math.min(30, 2 ** Math.min(5, failures + 1)))), failed: true,
        note: error instanceof Error ? error.message.slice(0, 120) : "error", candles: 0, now });
      if (consecutiveErrors >= 3) break;
    }
  }
  if (touchedLocks.length) await refreshLockStats(db, touchedLocks);
  return run;
}

async function tracker(db: AppDb, mint: string): Promise<{ fail_count: number } | null> {
  const rows = asRows<{ fail_count: unknown }>(await db.execute(sql`SELECT fail_count FROM price_tracker WHERE mint = ${mint}`));
  return rows[0] ? { fail_count: Number(rows[0].fail_count) || 0 } : null;
}
