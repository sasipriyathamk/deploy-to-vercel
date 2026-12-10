/**
 * Keel Intel capture. Three jobs, none of which ever sends anything:
 *  1. Freeze an entry snapshot the first time a token is Multi Intel (intel_entries). The row is never updated (the one exception is migration 0034's soft-exclude of entries under conf 77). Entries whose frozen conf is below the current INTEL_MIN_CONF stay in the table and are filtered out of lists, counts and win rate:
 *     it is insert-only (ON CONFLICT DO NOTHING) and tests fail if any source file issues an UPDATE on it.
 *  2. Record each later wallet-count increase as an event (x3 at time T with the MC then).
 *  3. Keep live fields moving (price, current MC, monotonic peak since entry). Entry and score never change.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { getDexSnapshots } from "@/lib/market";
import { fetchPoolOhlcv, peakSince } from "@/lib/live/ohlcv";
import { supplyOf } from "@/lib/live/step";
import { settleQuote } from "@/lib/logic/quote-tick";
import { INTEL_LOCK_MAX_AGE_MIN, INTEL_LOCK_MIN_CONF, INTEL_MIN_CONF, INTEL_MIN_MCAP_USD, evaluateGate, lockFromMs, type GateResult } from "./gate";
import type { IntelSnapshot } from "./types";

const MIN = 60_000;
/** A stored sample this close to the entry moment counts as exact; anything further is flagged approximate. */
export const EXACT_LAG_MS = 5 * MIN;
/** Samples further than this from the moment are ignored (current values are used instead and flagged). */
export const MAX_LAG_MS = 30 * MIN;
/** The GMGN score (Conf, safety, momentum, flow, smart/KOL) is sparse, so it is taken from further out when needed. */
export const SCORE_LAG_MS = 3 * 60 * MIN;
/** A capture later than this after the entry moment is a backfill, not a live freeze. */
export const LIVE_CAPTURE_MS = 20 * MIN;

type WalletRef = { address: string; label: string; at: string | null };

function walletsOf(raw: unknown): WalletRef[] {
  const v = asJson<unknown>(raw);
  if (!Array.isArray(v)) return [];
  return v.map((w) => {
    const o = (w ?? {}) as Record<string, unknown>;
    const at = asDate(o.firstBuyAt);
    return { address: String(o.address ?? ""), label: String(o.label ?? "wallet"), at: at ? at.toISOString() : null };
  });
}

type Sample = Omit<IntelSnapshot, "wallets">;
const EMPTY: Sample = {
  conf: null, safety: null, momentum: null, flow: null, mcap: null, price: null, liq: null, buys1h: null, sells1h: null,
  vol1h: null, chg1h: null, smart: null, kol: null, holders: null, src: "current", sampledAt: null, lagSec: null, scoreLagSec: null,
};

/**
 * Best stored data around a moment: the GMGN score history row (score, sub-scores, smart/KOL) and the nearest
 * check snapshot (DexScreener MC, liquidity, 1h flow). Whichever is closer wins MC/price; the other fills gaps.
 * Falls back to the token's current values, flagged src = "current".
 */
export async function sampleAround(db: AppDb, mint: string, atMs: number): Promise<Sample> {
  const lo = new Date(atMs - MAX_LAG_MS);
  const hi = new Date(atMs + MAX_LAG_MS);
  const at = new Date(atMs);
  const histWide = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT observed_at, confidence, safety, momentum, flow, price_usd, mcap_usd, liq_usd, holder_count, smart_degen_count,
      renowned_count, change_1h, metrics
    FROM token_score_history WHERE mint = ${mint} AND source <> 'refresh' AND observed_at BETWEEN ${new Date(atMs - SCORE_LAG_MS)} AND ${new Date(atMs + SCORE_LAG_MS)}
    ORDER BY abs(extract(epoch FROM (observed_at - ${at}))) LIMIT 1`))[0];
  const wideAt = asDate(histWide?.observed_at)?.getTime() ?? null;
  // Market numbers (MC, liquidity, 1h flow) only from a sample within MAX_LAG; the score may come from further out.
  const hist = wideAt != null && Math.abs(wideAt - atMs) <= MAX_LAG_MS ? histWide : undefined;
  const check = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT checked_at, payload->'snap' AS snap, payload->'score'->>'total' AS total
    FROM token_checks WHERE mint = ${mint} AND checked_at BETWEEN ${lo} AND ${hi} AND payload->'snap'->>'mcapUsd' IS NOT NULL
    ORDER BY abs(extract(epoch FROM (checked_at - ${at}))) LIMIT 1`))[0];
  const hAt = asDate(hist?.observed_at)?.getTime() ?? null;
  const cAt = asDate(check?.checked_at)?.getTime() ?? null;
  const snap = (asJson<Record<string, unknown>>(check?.snap) ?? {}) as Record<string, unknown>;
  const m = (asJson<Record<string, unknown>>(hist?.metrics) ?? {}) as Record<string, unknown>;
  const scoreLagSec = wideAt != null ? Math.round((wideAt - atMs) / 1000) : null;
  if (hist || check) {
    const histCloser = hAt != null && (cAt == null || Math.abs(hAt - atMs) <= Math.abs(cAt - atMs));
    const primaryAt = histCloser ? hAt : cAt;
    const pick = <T,>(a: T | null, b: T | null): T | null => (histCloser ? a ?? b : b ?? a);
    const hMcap = asNumber(hist?.mcap_usd);
    const cMcap = asNumber(snap.mcapUsd);
    const hPrice = asNumber(hist?.price_usd);
    const cPrice = asNumber(snap.priceUsd);
    return {
      conf: asNumber(histWide?.confidence),
      safety: asNumber(histWide?.safety),
      momentum: asNumber(histWide?.momentum),
      flow: asNumber(histWide?.flow),
      mcap: pick(hMcap, cMcap),
      price: pick(hPrice, cPrice),
      liq: pick(asNumber(hist?.liq_usd), asNumber(snap.liqUsd)),
      buys1h: asNumber(m.buys1h) ?? asNumber(snap.buysH1),
      sells1h: asNumber(m.sells1h) ?? asNumber(snap.sellsH1),
      vol1h: asNumber(m.volume1h) ?? asNumber(snap.volH1),
      chg1h: asNumber(hist?.change_1h) ?? asNumber(snap.priceChangeH1),
      smart: asNumber(histWide?.smart_degen_count),
      kol: asNumber(histWide?.renowned_count),
      holders: asNumber(histWide?.holder_count),
      scoreLagSec,
      src: histCloser ? "score_history" : "checks",
      sampledAt: primaryAt != null ? new Date(primaryAt).toISOString() : null,
      lagSec: primaryAt != null ? Math.round((primaryAt - atMs) / 1000) : null,
    };
  }
  const cur = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT confidence, last_price_usd, last_mcap_usd, last_liq_usd, last_buys_h1, last_sells_h1, last_vol_h1, last_price_change_h1,
      total_holders, gmgn, price_at FROM tokens WHERE mint = ${mint}`))[0];
  if (!cur) return { ...EMPTY };
  const g = (asJson<Record<string, unknown>>(cur.gmgn) ?? {}) as Record<string, unknown>;
  return {
    conf: asNumber(cur.confidence),
    safety: asNumber(g.safety),
    momentum: asNumber(g.momentum),
    flow: asNumber(g.flow),
    mcap: asNumber(cur.last_mcap_usd),
    price: asNumber(cur.last_price_usd),
    liq: asNumber(cur.last_liq_usd),
    buys1h: asNumber(cur.last_buys_h1),
    sells1h: asNumber(cur.last_sells_h1),
    vol1h: asNumber(cur.last_vol_h1),
    chg1h: asNumber(g.change1h) ?? asNumber(cur.last_price_change_h1),
    smart: asNumber(g.smartDegen),
    kol: asNumber(g.renowned),
    holders: asNumber(cur.total_holders),
    src: "current",
    sampledAt: asDate(cur.price_at)?.toISOString() ?? null,
    lagSec: null,
    scoreLagSec: null,
  };
}

export function approxNote(src: IntelSnapshot["src"], lagSec: number | null, source: "live" | "backfill", scoreLagSec: number | null = null): string | null {
  const parts: string[] = [];
  if (src === "current") parts.push("no stored sample near entry; used the token's values at capture time");
  else if (lagSec != null && Math.abs(lagSec) > EXACT_LAG_MS / 1000) {
    const m = Math.round(Math.abs(lagSec) / 60);
    parts.push(`nearest stored sample was ${m} min ${lagSec < 0 ? "before" : "after"} entry`);
  } else if (source === "backfill") {
    const s = Math.abs(lagSec ?? 0);
    parts.push(s < 90 ? "reconstructed from the stored sample taken at entry" : `reconstructed from the stored sample ${Math.round(s / 60)} min ${(lagSec ?? 0) < 0 ? "before" : "after"} entry`);
  }
  if (source === "backfill" && !parts.some((p) => p.startsWith("reconstructed"))) parts.push("backfilled after the fact");
  if (scoreLagSec != null && Math.abs(scoreLagSec) > MAX_LAG_MS / 1000) {
    const m = Math.round(Math.abs(scoreLagSec) / 60);
    parts.push(`Conf score is from ${m} min ${scoreLagSec < 0 ? "before" : "after"} entry`);
  }
  return parts.length ? parts.join("; ") : null;
}

export type CaptureOptions = {
  nowMs?: number;
  /** Tokens that reached x2 before this were alerted under the old rule: entry reconstructed from history, never alerted. */
  gateFromMs?: number;
  /** Gate verdicts already computed this tick (so the entry and the alert agree). Computed here when absent. */
  gate?: Map<string, GateResult>;
};

/**
 * Entry for a token that reached x2 before the gate existed: the first stored sample at/after x2 where Keel conf >= INTEL_MIN_CONF
 * and the sampled MC >= $11K. Null when no stored sample ever passed (the token is then judged live like any other).
 */
async function reconstructFromHistory(db: AppDb, mint: string, reachedMs: number): Promise<{ at: Date; conf: number; mcap: number } | null> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT observed_at, confidence, mcap_usd FROM token_score_history
    WHERE mint = ${mint} AND observed_at >= ${new Date(reachedMs)} AND confidence >= ${INTEL_MIN_CONF} AND mcap_usd >= ${INTEL_MIN_MCAP_USD}
    ORDER BY observed_at LIMIT 1`));
  const r = rows[0];
  if (!r) return null;
  return { at: asDate(r.observed_at)!, conf: asNumber(r.confidence)!, mcap: asNumber(r.mcap_usd)! };
}

/**
 * Freeze a Keel Intel entry for every Multi Intel token that has none AND passes the gate. Entry time is the first
 * moment the gate passed (reconstructed from stored samples for tokens that predate the gate, flagged approximate).
 * Insert-only. Never sends anything.
 */
export async function captureIntelEntries(db: AppDb, opts: CaptureOptions = {}): Promise<{ entries: number; events: number; pending: number }> {
  const nowMs = opts.nowMs ?? Date.now();
  // History reconstruction is off by default: only tokens that pass the gate LIVE get an entry (no retroactive entries).
  const gateFrom = opts.gateFromMs ?? 0;
  const out = { entries: 0, events: 0, pending: 0 };
  const missing = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT m.mint, m.wallets, m.wallet_count, m.reached_at FROM multi_intel m
    WHERE m.wallet_count >= 2 AND NOT EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = m.mint)
    ORDER BY m.reached_at LIMIT 80`));
  const gate = opts.gate ?? (await evaluateGate(db, missing.map((r) => String(r.mint))));
  for (const row of missing) {
    const mint = String(row.mint);
    const reachedAt = asDate(row.reached_at);
    if (!reachedAt) continue;
    const wallets = walletsOf(row.wallets);
    const count = Math.max(2, asNumber(row.wallet_count) ?? 2);
    let entryAt: Date | null = null;
    let conf: number | null = null;
    let mcap: number | null = null;
    let source: "live" | "backfill" = "live";
    if (reachedAt.getTime() < gateFrom) {
      const h = await reconstructFromHistory(db, mint, reachedAt.getTime());
      if (h) { entryAt = h.at; conf = h.conf; mcap = h.mcap; source = "backfill"; }
    }
    if (!entryAt) {
      const g = gate.get(mint);
      if (!g?.pass) { out.pending += 1; continue; }
      entryAt = new Date(nowMs);
      conf = g.conf;
      mcap = g.mcap;
    }
    const sample = await sampleAround(db, mint, entryAt.getTime());
    // The gate's own numbers are the frozen ones: they are what the alert showed and what passed.
    const frozen: Sample = { ...sample, conf, mcap };
    const approx = source === "backfill" || sample.src === "current" || sample.lagSec == null || Math.abs(sample.lagSec) * 1000 > EXACT_LAG_MS
      || (sample.scoreLagSec != null && Math.abs(sample.scoreLagSec) * 1000 > MAX_LAG_MS);
    const snapshot: IntelSnapshot = { ...frozen, wallets: wallets.slice(0, count) };
    const res = asRows<{ mint: string }>(await db.execute(sql`
      INSERT INTO intel_entries (mint, entry_at, entry_count, entry_mcap_usd, entry_price_usd, snapshot, source, approx, approx_note)
      VALUES (${mint}, ${entryAt}, ${count}, ${mcap}, ${sample.price}, ${JSON.stringify(snapshot)}::jsonb, ${source}, ${approx},
        ${approx ? approxNote(sample.src, sample.lagSec, source, sample.scoreLagSec) : null})
      ON CONFLICT (mint) DO NOTHING RETURNING mint`));
    out.entries += res.length;
  }
  // Events: counts above the highest one recorded, each at the time that wallet first bought.
  const grown = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT m.mint, m.wallets, m.wallet_count,
      COALESCE((SELECT max(v.count) FROM intel_events v WHERE v.mint = m.mint), 1) AS recorded
    FROM multi_intel m JOIN intel_entries e ON e.mint = m.mint AND e.excluded_at IS NULL
    WHERE m.wallet_count >= 2 AND m.wallet_count > COALESCE((SELECT max(v.count) FROM intel_events v WHERE v.mint = m.mint), 1)
    LIMIT 100`));
  for (const row of grown) {
    const mint = String(row.mint);
    const wallets = walletsOf(row.wallets);
    const recorded = asNumber(row.recorded) ?? 1;
    const count = Math.min(asNumber(row.wallet_count) ?? 0, wallets.length);
    for (let k = recorded + 1; k <= count; k += 1) {
      const w = wallets[k - 1]!;
      const at = w.at ? new Date(w.at) : new Date(nowMs);
      const sample = await sampleAround(db, mint, at.getTime());
      const late = nowMs - at.getTime() > LIVE_CAPTURE_MS;
      const approx = late || sample.src === "current" || sample.lagSec == null || Math.abs(sample.lagSec) * 1000 > EXACT_LAG_MS;
      const res = asRows<{ mint: string }>(await db.execute(sql`
        INSERT INTO intel_events (mint, count, at, mcap_usd, approx, wallet, label)
        VALUES (${mint}, ${k}, ${at}, ${sample.mcap}, ${approx}, ${w.address}, ${w.label})
        ON CONFLICT (mint, count) DO NOTHING RETURNING mint`));
      out.events += res.length;
    }
  }
  return out;
}

/**
 * Second entry path: a Conf80 lock with frozen conf >= INTEL_LOCK_MIN_CONF and MC >= $11K enters Keel Intel on its own
 * (entry_source 'lock'), even with fewer than 2 wallet buys. Only locks made from INTEL_LOCK_FROM_MS onward and within
 * INTEL_LOCK_MAX_AGE_MIN of now (no retroactive entries). A token that already has an entry (any source, excluded or
 * not) or was ever announced never enters twice: the multi path just tags it. Insert-only. Never sends anything.
 */
export async function captureLockEntries(db: AppDb, opts: { nowMs?: number; fromMs?: number } = {}): Promise<{ entries: number }> {
  const nowMs = opts.nowMs ?? Date.now();
  const fromMs = opts.fromMs ?? lockFromMs();
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.mint, c.locked_at, c.entry_confidence, c.entry_mcap_usd, c.entry_price_usd, m.wallets, m.wallet_count
    FROM conf80_locks c
    LEFT JOIN multi_intel m ON m.mint = c.mint AND m.wallet_count >= 2
    WHERE c.locked_at >= ${new Date(fromMs)}
      AND c.locked_at > ${new Date(nowMs - INTEL_LOCK_MAX_AGE_MIN * MIN)}
      AND c.entry_confidence >= ${INTEL_LOCK_MIN_CONF}
      AND c.entry_mcap_usd >= ${INTEL_MIN_MCAP_USD}
      AND NOT EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = c.mint)
      AND NOT EXISTS (SELECT 1 FROM intel_alerts a WHERE a.mint = c.mint AND a.tier = 0)
      AND NOT EXISTS (SELECT 1 FROM keel_notifications k WHERE k.mint = c.mint AND k.kind LIKE 'multi:%' AND k.status = 'sent')
    ORDER BY c.locked_at LIMIT 40`));
  let entries = 0;
  for (const row of rows) {
    const mint = String(row.mint);
    const lockedAt = asDate(row.locked_at);
    if (!lockedAt) continue;
    const conf = asNumber(row.entry_confidence);
    const mcap = asNumber(row.entry_mcap_usd);
    const count = Math.max(0, asNumber(row.wallet_count) ?? 0);
    const wallets = walletsOf(row.wallets);
    const sample = await sampleAround(db, mint, lockedAt.getTime());
    const price = asNumber(row.entry_price_usd) ?? sample.price;
    // The lock's own numbers are the frozen ones: they are what the alert shows.
    const frozen: Sample = { ...sample, conf, mcap, price };
    const approx = sample.src === "current" || sample.lagSec == null || Math.abs(sample.lagSec) * 1000 > EXACT_LAG_MS
      || (sample.scoreLagSec != null && Math.abs(sample.scoreLagSec) * 1000 > MAX_LAG_MS);
    const snapshot: IntelSnapshot = { ...frozen, wallets: wallets.slice(0, count) };
    const res = asRows<{ mint: string }>(await db.execute(sql`
      INSERT INTO intel_entries (mint, entry_at, entry_count, entry_mcap_usd, entry_price_usd, snapshot, source, approx, approx_note, entry_source)
      VALUES (${mint}, ${lockedAt}, ${count}, ${mcap}, ${price}, ${JSON.stringify(snapshot)}::jsonb, 'live', ${approx},
        ${approx ? approxNote(sample.src, sample.lagSec, "live", sample.scoreLagSec) : null}, 'lock')
      ON CONFLICT (mint) DO NOTHING RETURNING mint`));
    entries += res.length;
  }
  return { entries };
}

/** Fake Multi Intel (re-read as transfers) leaves no Keel Intel trace either. Lock-source entries are not Multi Intel, so they stay. */
export async function removeIntelFor(db: AppDb, mints: string[]): Promise<number> {
  if (mints.length === 0) return 0;
  const list = sql.join(mints.map((m) => sql`${m}`), sql`, `);
  await db.execute(sql`DELETE FROM intel_events WHERE mint IN (${list})`);
  await db.execute(sql`DELETE FROM intel_live WHERE mint IN (${list})`);
  const res = asRows<{ mint: string }>(await db.execute(sql`DELETE FROM intel_entries WHERE mint IN (${list}) AND entry_source <> 'lock' RETURNING mint`));
  return res.length;
}

// ---- live fields ----

export type IntelLiveOptions = {
  /** Candle reads this call (GeckoTerminal is gated at 10/min, shared with the live step). 0 = prices only. */
  maxOhlcv?: number;
  deadline?: number;
  nowMs?: number;
};

type Tracked = {
  mint: string; entryAt: number; entryMcap: number | null; nextCandleAt: number | null; candleAt: number | null;
  pool: string | null; price: number | null; mcap: number | null; peak: number | null;
  holdPrice: number | null; holdMcap: number | null; holdAt: number | null;
};

async function trackedMints(db: AppDb): Promise<Tracked[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT e.mint, e.entry_at, e.entry_mcap_usd, l.next_candle_at, l.candle_at, l.price_usd, l.mcap_usd, l.peak_mcap_usd,
      COALESCE(l.pool_address, p.pool_address, e.snapshot->>'poolAddress') AS pool,
      t.quote_hold_price_usd, t.quote_hold_mcap_usd, t.quote_hold_at
    FROM intel_entries e
    LEFT JOIN multi_intel m ON m.mint = e.mint
    LEFT JOIN intel_live l ON l.mint = e.mint
    LEFT JOIN price_tracker p ON p.mint = e.mint
    LEFT JOIN tokens t ON t.mint = e.mint
    WHERE e.excluded_at IS NULL AND (e.entry_source = 'lock' OR m.wallet_count >= 2)
    ORDER BY e.entry_at DESC`));
  return rows.map((r) => ({
    mint: String(r.mint),
    entryAt: asDate(r.entry_at)!.getTime(),
    entryMcap: asNumber(r.entry_mcap_usd),
    nextCandleAt: asDate(r.next_candle_at)?.getTime() ?? null,
    candleAt: asDate(r.candle_at)?.getTime() ?? null,
    pool: (r.pool as string | null) ?? null,
    price: asNumber(r.price_usd),
    mcap: asNumber(r.mcap_usd),
    peak: asNumber(r.peak_mcap_usd),
    holdPrice: asNumber(r.quote_hold_price_usd),
    holdMcap: asNumber(r.quote_hold_mcap_usd),
    holdAt: asDate(r.quote_hold_at)?.getTime() ?? null,
  }));
}


/** Stamp a sticky 2× hit from the after-entry peak (and after-entry token MC). Never clears. Also raises a lagging peak. */
export async function stampIntelHit2x(db: AppDb): Promise<void> {
  await db.execute(sql`
    UPDATE intel_live l
    SET
      peak_mcap_usd = GREATEST(
        COALESCE(l.peak_mcap_usd, 0),
        COALESCE(l.mcap_usd, 0),
        CASE WHEN t.price_at IS NOT NULL AND t.price_at >= e.entry_at THEN COALESCE(t.last_mcap_usd, 0) ELSE 0 END
      ),
      hit_2x_at = COALESCE(l.hit_2x_at, l.peak_at, l.price_at, t.price_at, now())
    FROM intel_entries e
    LEFT JOIN tokens t ON t.mint = e.mint
    WHERE e.mint = l.mint
      AND e.entry_mcap_usd IS NOT NULL AND e.entry_mcap_usd > 0
      AND GREATEST(
        COALESCE(l.peak_mcap_usd, 0),
        COALESCE(l.mcap_usd, 0),
        CASE WHEN t.price_at IS NOT NULL AND t.price_at >= e.entry_at THEN COALESCE(t.last_mcap_usd, 0) ELSE 0 END
      ) >= 2 * e.entry_mcap_usd
      AND (
        l.hit_2x_at IS NULL
        OR COALESCE(l.peak_mcap_usd, 0) < GREATEST(
          COALESCE(l.mcap_usd, 0),
          CASE WHEN t.price_at IS NOT NULL AND t.price_at >= e.entry_at THEN COALESCE(t.last_mcap_usd, 0) ELSE 0 END
        )
      )`);
}

export async function refreshIntelLive(db: AppDb, opts: IntelLiveOptions = {}): Promise<{ priced: number; candles: number; rateLimited: boolean; dexLimited: boolean }> {
  const now = opts.nowMs ?? Date.now();
  const deadline = opts.deadline ?? now + 25_000;
  const out = { priced: 0, candles: 0, rateLimited: false, dexLimited: false };
  const tracked = await trackedMints(db);
  if (tracked.length === 0) return out;
  const byMint = new Map(tracked.map((t) => [t.mint, t]));

  // Prices: DexScreener, 30 per call.
  for (let i = 0; i < tracked.length && Date.now() < deadline; i += 30) {
    const chunk = tracked.slice(i, i + 30).map((t) => t.mint);
    let snaps: Awaited<ReturnType<typeof getDexSnapshots>>;
    try {
      snaps = await getDexSnapshots(db, chunk, { freshAfter: new Date(now - 20_000) });
    } catch {
      out.dexLimited = true;
      break;
    }
    for (const [mint, s] of snaps) {
      const t = byMint.get(mint);
      const rawPrice = s.priceUsd ?? null;
      if (!t || rawPrice == null || !(rawPrice > 0)) continue;
      const rawMcap = s.mcapUsd ?? (supplyOf(mint, null, rawPrice) != null ? rawPrice * supplyOf(mint, null, rawPrice)! : null);
      const at = s.observedAt ? new Date(s.observedAt) : new Date(now);
      const settled = settleQuote({
        price: t.price, mcap: t.mcap, holdPrice: t.holdPrice, holdMcap: t.holdMcap, holdAt: t.holdAt,
        nextPrice: rawPrice, nextMcap: rawMcap, nextAt: at.getTime(), liqUsd: s.liqUsd,
      });
      const price = settled.price;
      const mcap = settled.mcap;
      const afterEntry = at.getTime() >= t.entryAt;
      const raisePeak = settled.acceptedNext && afterEntry && mcap != null && mcap > 0;
      await db.execute(sql`
        INSERT INTO intel_live (mint, price_usd, mcap_usd, liq_usd, price_at, peak_mcap_usd, peak_price_usd, peak_at, pool_address, updated_at)
        VALUES (${mint}, ${price}, ${mcap}, ${settled.acceptedNext ? s.liqUsd ?? null : null}, ${at},
          ${raisePeak ? mcap : null}, ${raisePeak ? price : null}, ${raisePeak ? at : null}, ${s.poolAddress ?? null}, now())
        ON CONFLICT (mint) DO UPDATE SET
          price_usd = COALESCE(EXCLUDED.price_usd, intel_live.price_usd),
          mcap_usd = COALESCE(EXCLUDED.mcap_usd, intel_live.mcap_usd),
          liq_usd = COALESCE(EXCLUDED.liq_usd, intel_live.liq_usd), price_at = EXCLUDED.price_at,
          pool_address = COALESCE(EXCLUDED.pool_address, intel_live.pool_address),
          peak_mcap_usd = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_mcap_usd ELSE intel_live.peak_mcap_usd END,
          peak_price_usd = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_price_usd ELSE intel_live.peak_price_usd END,
          peak_at = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_at ELSE intel_live.peak_at END,
          updated_at = now()`);
      await db.execute(sql`UPDATE tokens SET quote_hold_price_usd = ${settled.holdPrice}, quote_hold_mcap_usd = ${settled.holdMcap},
        quote_hold_at = ${settled.holdAt != null ? new Date(settled.holdAt).toISOString() : null} WHERE mint = ${mint}`);
      t.price = price;
      t.mcap = mcap;
      t.holdPrice = settled.holdPrice;
      t.holdMcap = settled.holdMcap;
      t.holdAt = settled.holdAt;
      if (raisePeak && mcap != null && (t.peak == null || mcap > t.peak)) t.peak = mcap;
      if (s.poolAddress && !t.pool) t.pool = s.poolAddress;
      out.priced += 1;
    }
  }

  // Candle highs since entry: catches the spikes between our price samples. Newest tokens refresh more often.
  const budget = opts.maxOhlcv ?? 0;
  if (budget > 0) {
    const due = tracked
      .filter((t) => !t.nextCandleAt || t.nextCandleAt <= now)
      .sort((a, b) => (a.candleAt ?? 0) - (b.candleAt ?? 0));
    for (const t of due) {
      if (out.candles >= budget || Date.now() > deadline - 6_000 || out.rateLimited) break;
      const ageH = (now - t.entryAt) / 3_600_000;
      const waitMs = (ageH < 6 ? 4 : ageH < 48 ? 20 : 60) * MIN;
      if (!t.pool) {
        await db.execute(sql`INSERT INTO intel_live (mint, next_candle_at) VALUES (${t.mint}, ${new Date(now + 30 * MIN)})
          ON CONFLICT (mint) DO UPDATE SET next_candle_at = EXCLUDED.next_candle_at`);
        continue;
      }
      try {
        const res = await fetchPoolOhlcv(db, t.pool, t.mint, t.entryAt, now);
        out.candles += 1;
        if ("missing" in res) {
          await db.execute(sql`UPDATE intel_live SET next_candle_at = ${new Date(now + 30 * MIN)} WHERE mint = ${t.mint}`);
          continue;
        }
        const best = peakSince(res.candles, t.entryAt, res.request.bucketMs, { strictAfter: true });
        const supply = supplyOf(t.mint, t.mcap, t.price);
        const peakMcap = best && supply ? best.high * supply : null;
        await db.execute(sql`
          INSERT INTO intel_live (mint, peak_mcap_usd, peak_price_usd, peak_at, pool_address, candle_at, next_candle_at)
          VALUES (${t.mint}, ${peakMcap}, ${best?.high ?? null}, ${best ? new Date(best.at) : null}, ${t.pool}, ${new Date(now)}, ${new Date(now + waitMs)})
          ON CONFLICT (mint) DO UPDATE SET
            peak_mcap_usd = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_mcap_usd ELSE intel_live.peak_mcap_usd END,
            peak_price_usd = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_price_usd ELSE intel_live.peak_price_usd END,
            peak_at = CASE WHEN EXCLUDED.peak_mcap_usd IS NOT NULL AND EXCLUDED.peak_mcap_usd > COALESCE(intel_live.peak_mcap_usd, 0) THEN EXCLUDED.peak_at ELSE intel_live.peak_at END,
            candle_at = EXCLUDED.candle_at, next_candle_at = EXCLUDED.next_candle_at,
            pool_address = COALESCE(intel_live.pool_address, EXCLUDED.pool_address), updated_at = now()`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (/429|rate/i.test(msg)) out.rateLimited = true;
        await db.execute(sql`INSERT INTO intel_live (mint, next_candle_at) VALUES (${t.mint}, ${new Date(now + 2 * MIN)})
          ON CONFLICT (mint) DO UPDATE SET next_candle_at = EXCLUDED.next_candle_at`);
      }
    }
  }
  await stampIntelHit2x(db);
  return out;
}
