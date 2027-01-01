import { atLockGMGN, atLockPlus, backfillJoin, postLockBackfill, quarantinedPeak } from "./integrity";
import { recordEvidence } from "../desk/evidence";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import type { GmgnMetrics } from "@/lib/gmgn/scores";
import { CONF80_MCAP_FRESH_MIN, CONF80_MIN_MCAP_USD, ENTRY_MAX_MCAP_USD, MAX_MCAP_USD, MCAP_BANDS, exceedsMaxMcap, mcapFlags } from "@/lib/market-bands";
import { CONF80_LOCK_VETO_SQL, INSIDER_COUNT_NEEDS_SHARE } from "@/lib/logic/lock-vetoes";
import { isBelowDeadMc } from "@/lib/logic/lifecycle";
import { winRateOutcome } from "@/lib/intel/stats";

function num(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Canonical receipt clock and field equality: NULL/legacy/mixed/pre-lock
 * observations cannot change post-lock performance. No job time substitution.
 * Keep the two basis clocks separate and only advance a ledger from a newer receipt.
 */
export const MARKET_RECEIPT_PROVENANCE_SQL = `(t.market_receipt->>'status' = 'valid' AND t.market_receipt->>'v'='1' AND t.market_receipt->>'mint' = t.mint
  AND t.market_receipt->>'baseMint' = t.mint
  AND ((t.market_receipt->>'scope'='pool' AND NULLIF(t.market_receipt->>'pool','') IS NOT NULL)
    OR (t.market_receipt->>'scope'='token' AND t.market_receipt->'pool'='null'::jsonb))
  AND NULLIF(t.market_receipt->>'source','') IS NOT NULL
  AND t.market_receipt->>'clockKind' IN ('provider_received','provider_observed')
  AND CASE WHEN jsonb_typeof(t.market_receipt->'receivedAt')='number'
    AND jsonb_typeof(t.market_receipt->'observedAt')='number' THEN
    (t.market_receipt->>'receivedAt')::numeric >= (t.market_receipt->>'observedAt')::numeric
    AND (t.market_receipt->>'receivedAt')::numeric <= extract(epoch from now())*1000
    AND (t.market_receipt->>'clockKind'<>'provider_received' OR t.market_receipt->>'receivedAt'=t.market_receipt->>'observedAt') ELSE false END)`;
const canonicalField = (field: string, value: string, time: string) => `(
  ${MARKET_RECEIPT_PROVENANCE_SQL}
  AND t.market_receipt->'fields'->'${field}' = to_jsonb(${value})
  AND t.market_receipt->'observedAt' = to_jsonb(floor(extract(epoch from ${time})*1000)::bigint)
  AND ${value} > 0 AND ${time} > c.locked_at AND ${time} <= now()
  AND (c.current_receipt_at IS NULL OR ${time} > c.current_receipt_at))`;
export const PRICE_OBS_SQL = canonicalField("price","t.last_price_usd","t.price_at");
export const MCAP_OBS_SQL = `(${canonicalField("mc","t.last_mcap_usd","t.mcap_at")} AND t.market_receipt->>'capOrigin' LIKE '%.marketCap')`;
const PRICE_PEAK_SQL = `(${PRICE_OBS_SQL} AND (c.peak_price_usd IS NULL OR t.last_price_usd > c.peak_price_usd))`;
const MCAP_PEAK_SQL = `(${MCAP_OBS_SQL} AND (c.peak_mcap_usd IS NULL OR t.last_mcap_usd > c.peak_mcap_usd))`;

export const GAIN_SQL = `CASE
  WHEN ${PRICE_OBS_SQL} AND c.entry_price_usd > 0 THEN (t.last_price_usd / c.entry_price_usd - 1) * 100
  WHEN ${MCAP_OBS_SQL} AND (c.entry_price_usd IS NULL OR c.entry_price_usd<=0) AND c.entry_mcap_usd > 0 THEN (t.last_mcap_usd / c.entry_mcap_usd - 1) * 100
  ELSE c.gain_pct END`;
export const GAIN_AT_SQL = `CASE
  WHEN ${PRICE_OBS_SQL} AND c.entry_price_usd>0 THEN t.price_at
  WHEN ${MCAP_OBS_SQL} AND (c.entry_price_usd IS NULL OR c.entry_price_usd<=0) AND c.entry_mcap_usd>0 THEN t.mcap_at
  ELSE c.gain_observed_at END`;
export const GAIN_BASIS_SQL = `CASE
  WHEN ${PRICE_OBS_SQL} AND c.entry_price_usd>0 THEN 'price'
  WHEN ${MCAP_OBS_SQL} AND (c.entry_price_usd IS NULL OR c.entry_price_usd<=0) AND c.entry_mcap_usd>0 THEN 'mcap'
  ELSE c.gain_basis END`;
export const PEAK_GAIN_SQL = `CASE
  WHEN ${PRICE_PEAK_SQL} AND c.entry_price_usd > 0 THEN (t.last_price_usd / c.entry_price_usd - 1) * 100
  WHEN ${MCAP_PEAK_SQL} AND (c.entry_price_usd IS NULL OR c.entry_price_usd <= 0) AND c.entry_mcap_usd > 0
    THEN (t.last_mcap_usd / c.entry_mcap_usd - 1) * 100
  ELSE c.peak_gain_pct END`;
const PEAK_AT_SQL = `CASE
  WHEN ${PRICE_PEAK_SQL} AND c.entry_price_usd > 0 THEN t.price_at
  WHEN ${MCAP_PEAK_SQL} AND (c.entry_price_usd IS NULL OR c.entry_price_usd <= 0) THEN t.mcap_at
  ELSE c.peak_at END`;
const CURRENT_RECEIPT_SQL = `CASE WHEN ${PRICE_OBS_SQL} AND ${MCAP_OBS_SQL} THEN GREATEST(t.price_at,t.mcap_at)
  WHEN ${PRICE_OBS_SQL} THEN t.price_at WHEN ${MCAP_OBS_SQL} THEN t.mcap_at ELSE c.current_receipt_at END`;
export const HIT_2X_SQL = `CASE WHEN c.hit_2x_at IS NOT NULL THEN c.hit_2x_at
  WHEN ${PRICE_OBS_SQL} AND c.entry_price_usd > 0 AND t.last_price_usd >= 2*c.entry_price_usd THEN t.price_at
  WHEN ${MCAP_OBS_SQL} AND c.entry_mcap_usd > 0 AND t.last_mcap_usd >= 2*c.entry_mcap_usd THEN t.mcap_at
  ELSE NULL END`;

/** GMGN snapshot no older than 15 min (shadow sub-scores captured at lock). */
const FRESH_SQL = `(t.gmgn ? 'safety' AND (t.gmgn->>'at')::bigint BETWEEN (extract(epoch from now()) * 1000 - 900000) AND extract(epoch from now()) * 1000)`;



/** Refresh locks from tokens already in the DB. No external API calls. Never throws. */
export async function runConf80Step(db: AppDb, deadline = Date.now() + 15_000): Promise<{ locked: number; updated: number; holders?: number; note?: string }> {
  try {
    // Keep enough time to perform the mandatory lock/ledger/ready/capture updates.
    const holders = Date.now()+5_000<deadline ? await refreshPendingHolders(db, deadline-5_000).catch(() => 0) : 0;
    if(Date.now()+2_000>=deadline)return {locked:0,updated:0,holders,note:"partial; lock sync deferred"};
    const result=await db.transaction(async tx=>{
      // One atomic unit: never commit half a lock cycle when the statement budget expires.
      const bounded=new Proxy(tx,{get(target,key) {
        if(key==="execute")return async (query:Parameters<AppDb["execute"]>[0])=>{
          const remaining=Math.floor(deadline-Date.now()-800);
          if(remaining<=0)throw new Error("conf80 deadline");
          await target.execute(sql.raw("SET LOCAL statement_timeout = '"+remaining+"ms'"));
          return target.execute(query);
        };
        const member=Reflect.get(target,key);return typeof member==="function"?member.bind(target):member;
      }}) as unknown as AppDb;
      return syncConf80(bounded);
    });
    return {...result,holders};
  } catch (error) {
    console.error("[keel] conf80", error);
    return { locked: 0, updated: 0, note: "sync failed" };
  }
}

/** A token's new receipt is immutable source evidence, not job freshness.
 * Legacy rows and completion-only capture fields have no exact identity/clock proof. */
const RECEIPT_MC_SQL = "(t.market_receipt#>>'{fields,mc}')::float8";
const RECEIPT_PRICE_SQL = "(t.market_receipt#>>'{fields,price}')::float8";
const RECEIPT_LIQ_SQL = "(t.market_receipt#>>'{fields,liq}')::float8";
const TOKEN_MCAP_FRESH_SQL = `(CASE WHEN
  t.market_receipt->>'status'='valid' AND t.market_receipt->>'v'='1'
  AND t.market_receipt->>'mint'=t.mint AND t.market_receipt->>'baseMint'=t.mint
  AND ((t.market_receipt->>'scope'='pool' AND NULLIF(t.market_receipt->>'pool','') IS NOT NULL)
       OR (t.market_receipt->>'scope'='token' AND t.market_receipt->'pool'='null'::jsonb))
  AND t.market_receipt->>'clockKind' IN ('provider_received','provider_observed')
  AND NULLIF(t.market_receipt->>'source','') IS NOT NULL
  AND t.market_receipt->>'capOrigin' LIKE '%.marketCap'
  AND jsonb_typeof(t.market_receipt->'observedAt')='number' AND jsonb_typeof(t.market_receipt->'receivedAt')='number'
  AND jsonb_typeof(t.market_receipt#>'{fields,mc}')='number'
  AND jsonb_typeof(t.market_receipt#>'{fields,price}') IN ('number','null')
  AND jsonb_typeof(t.market_receipt#>'{fields,liq}') IN ('number','null')
  THEN t.mcap_at BETWEEN now()-interval '${CONF80_MCAP_FRESH_MIN} minutes' AND now()
  AND abs(extract(epoch from t.mcap_at)*1000 - (t.market_receipt->>'observedAt')::numeric)<1
  AND (t.market_receipt->>'receivedAt')::numeric >= (t.market_receipt->>'observedAt')::numeric
  AND (t.market_receipt->>'clockKind'<>'provider_received' OR t.market_receipt->>'receivedAt'=t.market_receipt->>'observedAt')
  AND (t.market_receipt->>'receivedAt')::numeric <= extract(epoch from now())*1000
  AND ${RECEIPT_MC_SQL}>0 AND ${RECEIPT_MC_SQL}=t.last_mcap_usd
  AND (${RECEIPT_PRICE_SQL} IS NULL OR (${RECEIPT_PRICE_SQL}>0 AND ${RECEIPT_PRICE_SQL}=t.last_price_usd AND t.price_at=t.mcap_at))
  AND (${RECEIPT_LIQ_SQL} IS NULL OR (${RECEIPT_LIQ_SQL}>=0 AND ${RECEIPT_LIQ_SQL}=t.last_liq_usd))
  ELSE false END)`;
export const CONF80_EFF_MCAP_SQL = `(CASE WHEN ${TOKEN_MCAP_FRESH_SQL} THEN ${RECEIPT_MC_SQL} END)`;
/** Existing published confidence and safety vetoes are unchanged. Source-coherent effective cap checked below. */
const CONF80_BASE_SQL = `t.confidence > 80
          AND (t.last_mcap_usd IS NULL OR t.last_mcap_usd <= ${MAX_MCAP_USD})
          AND ${CONF80_LOCK_VETO_SQL}
          AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)`;
/** A full-response timestamp is not evidence of measured insider share when count >=80. */
export const HOLDERS_KNOWN_SQL = `(t.top10_pct IS NOT NULL AND
  (t.insider_supply_pct IS NOT NULL OR
   (COALESCE(t.rug_insiders,0)<${INSIDER_COUNT_NEEDS_SHARE} AND (COALESCE(t.rug_insiders,0)=0 OR t.rug_full_at IS NOT NULL))))`;
/** How long a lock waits for holder data before it locks anyway, tagged "unverified". */
export const HOLDERS_HOLD_MIN = 10;

export async function syncConf80(db: AppDb): Promise<{ locked: number; updated: number; ready?: number }> {
  const inserted = asRows<{ mint: string }>(
    await db.execute(sql.raw(`
      WITH cand AS (
        SELECT t.mint, ${CONF80_EFF_MCAP_SQL} AS eff_mcap, ${TOKEN_MCAP_FRESH_SQL} AS token_fresh, ${HOLDERS_KNOWN_SQL} AS holders_known
        FROM tokens t
        WHERE ${CONF80_BASE_SQL}
      ),
      ins AS (
        INSERT INTO conf80_locks (
          mint, symbol, locked_at, entry_confidence, entry_price_usd, entry_mcap_usd, entry_liq_usd,
          cur_confidence, cur_price_usd, cur_mcap_usd, gain_pct,
          peak_price_usd, peak_mcap_usd, peak_gain_pct, peak_at, min_confidence, last_updated_at,
          entry_safety, entry_momentum, entry_flow, entry_gmgn_at, a_plus_at_lock,
          ready_at, mcap_crossed_at, mcap_source,
          first_locked_at, first_entry_mcap_usd, relock, holders_unverified, pre_graduation, entry_market_receipt, current_receipt_at, peak_price_observed_at, peak_mcap_observed_at, gain_observed_at, gain_basis
        )
        SELECT
          t.mint, t.symbol, now(), t.confidence, ${RECEIPT_PRICE_SQL}, cand.eff_mcap, ${RECEIPT_LIQ_SQL},
          t.confidence, ${RECEIPT_PRICE_SQL}, cand.eff_mcap, 0,
          ${RECEIPT_PRICE_SQL}, cand.eff_mcap, 0, now(), t.confidence, now(),
          CASE WHEN ${FRESH_SQL} THEN (t.gmgn->>'safety')::int END,
          CASE WHEN ${FRESH_SQL} THEN (t.gmgn->>'momentum')::int END,
          CASE WHEN ${FRESH_SQL} THEN (t.gmgn->>'flow')::int END,
          CASE WHEN ${FRESH_SQL} THEN to_timestamp((t.gmgn->>'at')::bigint / 1000.0) END,
          (SELECT e.qualified FROM a_plus_evals e WHERE e.mint=t.mint AND e.evaluated_at BETWEEN now() - interval '15 minutes' AND now()),
          r.ready_at, CASE WHEN r.mint IS NOT NULL THEN now() END,
          'token',
          COALESCE(lg.first_locked_at, now()), COALESCE(lg.first_entry_mcap_usd, cand.eff_mcap), lg.mint IS NOT NULL,
          NOT cand.holders_known,
          (t.graduated IS FALSE
            AND lower(COALESCE(t.dex_id,'')) IN ('pumpfun','pump.fun','meteoradbc','launchlab','raydium_launchlab')
            AND COALESCE(lower(t.gmgn->>'exchange'),'') IN ('','pump','meteora_virtual_curve','launchlab','raydium_launchlab')
            AND NOT EXISTS (SELECT 1 FROM token_checks ch WHERE ch.mint=t.mint AND ch.checked_at<=now() AND (ch.payload->'snap'->>'migrated'='true' OR ch.payload->'snap'->>'dexId' IN ('pumpswap','pump_amm','raydium','meteora','orca')))
            AND COALESCE((
              SELECT lower(ch.payload->'snap'->>'dexId') IN ('pumpfun','pump.fun','meteoradbc','launchlab','raydium_launchlab')
                AND COALESCE(ch.payload->'snap'->>'migrated','false') <> 'true'
              FROM token_checks ch WHERE ch.mint=t.mint AND ch.checked_at BETWEEN now()-interval '15 minutes' AND now()
                AND ch.payload->'snap'->>'dexId' IS NOT NULL
              ORDER BY ch.checked_at DESC LIMIT 1
            ),false)), t.market_receipt, t.mcap_at, CASE WHEN ${RECEIPT_PRICE_SQL} IS NOT NULL THEN t.mcap_at END, t.mcap_at, t.mcap_at, CASE WHEN ${RECEIPT_PRICE_SQL} IS NOT NULL THEN 'price' ELSE 'mcap' END
        FROM cand
        JOIN tokens t ON t.mint = cand.mint
        LEFT JOIN conf80_ready r ON r.mint = cand.mint AND r.locked_at IS NULL
        LEFT JOIN conf80_lock_ledger lg ON lg.mint = cand.mint
        WHERE cand.eff_mcap BETWEEN ${CONF80_MIN_MCAP_USD} AND ${ENTRY_MAX_MCAP_USD}
          AND (cand.holders_known OR (r.holders_pending_at <= now() - interval '${HOLDERS_HOLD_MIN} minutes'
            AND COALESCE(t.rug_insiders, 0) < ${INSIDER_COUNT_NEEDS_SHARE}))
        RETURNING mint, locked_at, entry_mcap_usd, entry_price_usd, entry_liq_usd, entry_confidence, pre_graduation
      ),
      fresh AS (
 INSERT INTO fresh_lifecycle_entries (mint,locked_at,symbol,tagged,entry_mcap_usd,entry_price_usd,entry_liq_usd,entry_confidence,pre_at,pre_dex,pre_migrated,pre_gmgn_at,pre_gmgn_exchange,prior_pool,entry_snapshot,entry_gmgn,peak_mc,peak_price,peak_at) SELECT c.mint,c.locked_at,t.symbol,COALESCE(c.pre_graduation,false),c.entry_mcap_usd,c.entry_price_usd,c.entry_liq_usd,c.entry_confidence,p.checked_at,p.snap->>'dexId',COALESCE(p.snap->>'migrated','false')='true',g.observed_at,g.metrics->>'exchange',
 EXISTS(SELECT 1 FROM token_checks ch WHERE ch.mint=c.mint AND ch.checked_at<=c.locked_at AND (ch.payload->'snap'->>'dexId' IN ('pumpswap','pump_amm','raydium','meteora','orca') OR ch.payload->'snap'->>'migrated'='true')),
 CASE WHEN p.checked_at>=c.locked_at-interval '15 minutes' THEN p.snap END,
 CASE WHEN g.observed_at>=c.locked_at-interval '15 minutes' THEN g.metrics END,c.entry_mcap_usd,c.entry_price_usd,c.locked_at FROM ins c JOIN tokens t ON t.mint=c.mint
 LEFT JOIN LATERAL (SELECT checked_at,payload->'snap' snap FROM token_checks WHERE mint=c.mint AND checked_at<=c.locked_at AND payload->'snap'->>'dexId' IS NOT NULL ORDER BY checked_at DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL (SELECT observed_at,metrics FROM token_score_history WHERE mint=c.mint AND observed_at<=c.locked_at AND metrics->>'exchange' IS NOT NULL ORDER BY observed_at DESC LIMIT 1) g ON true WHERE (c.pre_graduation OR (t.graduated IS FALSE AND lower(COALESCE(t.dex_id,'')) IN ('pumpfun','pump.fun','meteoradbc','launchlab','raydium_launchlab'))) ON CONFLICT DO NOTHING RETURNING mint
      ),
      led AS (
        INSERT INTO conf80_lock_ledger (mint, first_locked_at, first_entry_mcap_usd, first_entry_price_usd, last_locked_at, first_liq_usd, first_confidence, first_seen_at)
        SELECT i.mint, i.locked_at, i.entry_mcap_usd, i.entry_price_usd, i.locked_at, i.entry_liq_usd, i.entry_confidence, t.first_seen_at FROM ins i JOIN tokens t ON t.mint=i.mint
        ON CONFLICT (mint) DO UPDATE SET last_locked_at = EXCLUDED.last_locked_at, lock_count = conf80_lock_ledger.lock_count + 1
        RETURNING mint
      )
      SELECT mint FROM ins
    `)),
  );
  const lockedMints = inserted.map((r) => r.mint);
  // BQ observation is optional and runs only AFTER the immutable lock is written.
  if (lockedMints.length && process.env.VERCEL_ENV === "production") {
    try {
      const { captureAtLock } = await import("../buyer-quality/prospective-worker");
      await captureAtLock(db, lockedMints);
    } catch (error) {
      console.warn("[bq-v4] at-lock cache capture failed", { mints:lockedMints, reason: error instanceof Error && /timeout|canceling statement/i.test(error.message) ? "timeout" : "capture_failed" });
    }
  }

  if (lockedMints.length) {
    await db.execute(sql`UPDATE conf80_ready SET locked_at = now(), passing = false, last_eval_at = now()
      WHERE locked_at IS NULL AND mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(lockedMints)}::jsonb))`);
  }
  // Ready = passes every other check but waits: MC below the minimum / unknown / stale, or holder data pending
  // (held up to HOLDERS_HOLD_MIN while RugCheck is re-fetched). ready_at is set once and never reset; passing mirrors this tick.
  const ready = asRows<{ mint: string }>(
    await db.execute(sql.raw(`
      INSERT INTO conf80_ready (mint, symbol, ready_at, ready_confidence, ready_mcap_usd, reason, last_mcap_usd, last_eval_at, passing, holders_pending_at)
      SELECT t.mint, t.symbol, now(), t.confidence, e.m,
        CASE WHEN e.m IS NULL THEN 'mcap_unknown' WHEN e.m < ${CONF80_MIN_MCAP_USD} THEN 'below_min' ELSE 'holders_pending' END,
        e.m, now(), true, CASE WHEN ${HOLDERS_KNOWN_SQL} THEN NULL ELSE now() END
      FROM tokens t CROSS JOIN LATERAL (SELECT ${CONF80_EFF_MCAP_SQL} AS m) e
      WHERE ${CONF80_BASE_SQL}
        AND (e.m IS NULL OR e.m <= ${ENTRY_MAX_MCAP_USD})
        AND (e.m IS NULL OR e.m < ${CONF80_MIN_MCAP_USD} OR NOT ${HOLDERS_KNOWN_SQL})
      ON CONFLICT (mint) DO UPDATE SET
        symbol = COALESCE(EXCLUDED.symbol, conf80_ready.symbol),
        reason = EXCLUDED.reason,
        last_mcap_usd = EXCLUDED.last_mcap_usd,
        last_eval_at = now(),
        passing = true,
        holders_pending_at = CASE WHEN EXCLUDED.holders_pending_at IS NULL THEN conf80_ready.holders_pending_at
          ELSE COALESCE(conf80_ready.holders_pending_at, EXCLUDED.holders_pending_at) END
      WHERE conf80_ready.locked_at IS NULL
      RETURNING mint
    `)),
  );
  await db.execute(sql`UPDATE conf80_ready SET passing = false, last_eval_at = now()
    WHERE locked_at IS NULL AND passing
      AND mint NOT IN (SELECT jsonb_array_elements_text(${JSON.stringify(ready.map((r) => r.mint))}::jsonb))`);
  // Data capture (record-only): freeze what Keel knew at the lock and queue a full multi-source pull.
  if (inserted.length) {
    try {
      const { queueLockSnapshots } = await import("@/lib/capture/worker");
      await queueLockSnapshots(db, inserted.map((r) => r.mint));
    } catch (error) {
      console.warn("[keel] capture lock snapshot", error instanceof Error ? error.message.slice(0, 120) : "failed");
    }
  }
  const updated = asRows<{ n: unknown }>(
    await db.execute(sql.raw(`
      WITH upd AS (
        UPDATE conf80_locks c SET
          symbol = COALESCE(t.symbol, c.symbol),
          cur_confidence = t.confidence,
          cur_price_usd = CASE WHEN ${PRICE_OBS_SQL} THEN t.last_price_usd ELSE c.cur_price_usd END,
          cur_mcap_usd = CASE WHEN ${MCAP_OBS_SQL} THEN t.last_mcap_usd ELSE c.cur_mcap_usd END,
          gain_pct = ${GAIN_SQL}, gain_observed_at=${GAIN_AT_SQL}, gain_basis=${GAIN_BASIS_SQL},
          peak_price_usd = CASE
            WHEN ${PRICE_PEAK_SQL} THEN t.last_price_usd
            ELSE c.peak_price_usd
          END,
          peak_mcap_usd = CASE
            WHEN ${MCAP_PEAK_SQL} THEN t.last_mcap_usd
            ELSE c.peak_mcap_usd
          END,
          peak_gain_pct = ${PEAK_GAIN_SQL},
          peak_at = ${PEAK_AT_SQL},
          current_receipt_at = ${CURRENT_RECEIPT_SQL},
          peak_price_observed_at = CASE WHEN ${PRICE_PEAK_SQL} THEN t.price_at ELSE c.peak_price_observed_at END,
          peak_mcap_observed_at = CASE WHEN ${MCAP_PEAK_SQL} THEN t.mcap_at ELSE c.peak_mcap_observed_at END,
          hit_2x_at = ${HIT_2X_SQL},
          min_confidence = CASE
            WHEN t.confidence IS NULL THEN c.min_confidence
            WHEN c.min_confidence IS NULL THEN t.confidence
            ELSE LEAST(c.min_confidence, t.confidence)
          END,
          last_updated_at = now()
        FROM tokens t
        WHERE t.mint = c.mint
          AND (
            COALESCE(t.symbol, c.symbol) IS DISTINCT FROM c.symbol
            OR t.confidence IS DISTINCT FROM c.cur_confidence
            OR ${PRICE_OBS_SQL}
            OR ${MCAP_OBS_SQL}
            OR (${GAIN_SQL}) IS DISTINCT FROM c.gain_pct
            OR ${PRICE_PEAK_SQL}
            OR ${MCAP_PEAK_SQL}
            OR (${PEAK_GAIN_SQL}) IS DISTINCT FROM c.peak_gain_pct
            OR (t.confidence IS NOT NULL AND (c.min_confidence IS NULL OR t.confidence < c.min_confidence))
          )
        RETURNING c.mint,c.locked_at,c.peak_mcap_usd,c.peak_price_usd,c.peak_at
      ), fresh AS (
        UPDATE fresh_lifecycle_entries f SET peak_mc=GREATEST(f.peak_mc,u.peak_mcap_usd),peak_price=GREATEST(f.peak_price,u.peak_price_usd),
          peak_at=CASE WHEN u.peak_price_usd>COALESCE(f.peak_price,0) OR (f.peak_price IS NULL AND u.peak_mcap_usd>COALESCE(f.peak_mc,0)) THEN u.peak_at ELSE f.peak_at END
        FROM upd u WHERE f.mint=u.mint AND f.locked_at=u.locked_at RETURNING f.mint
      )
      SELECT COUNT(*)::int AS n FROM upd
    `)),
  );
  await recordEvidence(db).catch(() => console.warn("Desk observation skipped"));
  return { locked: inserted.length, updated: num(updated[0]?.n) ?? 0, ready: ready.length };
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Holder-data re-fetch (free RugCheck full report only, never the summary): Conf80 tokens held for holder data,
 * then locks tagged "unverified" (last 24h) so their top-10/insider fields backfill. At most `limit` per tick,
 * inside the deadline. Returns how many tokens got holder data.
 */
export async function refreshPendingHolders(db: AppDb, deadline: number, limit = 4): Promise<number> {
  const rows = asRows<{ mint: string }>(await db.execute(sql.raw(`
    SELECT mint FROM (
      SELECT r.mint, 0 AS pri, r.ready_at AS at FROM conf80_ready r JOIN tokens t ON t.mint = r.mint
      WHERE r.locked_at IS NULL AND r.passing AND NOT ${HOLDERS_KNOWN_SQL}
      UNION ALL
      SELECT c.mint, 1 AS pri, c.locked_at AS at FROM conf80_locks c JOIN tokens t ON t.mint = c.mint
      WHERE c.holders_unverified AND c.locked_at > now() - interval '24 hours' AND NOT ${HOLDERS_KNOWN_SQL}
    ) x ORDER BY pri, at LIMIT ${Math.max(1, Math.min(10, limit))}`)));
  let filled = 0;
  for (const { mint } of rows) {
    if (Date.now() + 8_000 > deadline) break;
    const { loadRug } = await import("@/lib/market");
    let rug;
    try {
      rug = await loadRug(db, mint, { fullOnly: true });
    } catch {
      break; // rate limited: next tick
    }
    if (!rug || !rug.full) continue;
    await db.execute(sql`UPDATE tokens SET
        top10_pct = COALESCE(${rug.top10Pct}, top10_pct),
        top_holder_pct = COALESCE(${rug.topHolderPct}, top_holder_pct),
        rug_insiders = COALESCE(${rug.graphInsiders}, rug_insiders),
        insider_supply_pct = COALESCE(${rug.insiderSupplyPct}, insider_supply_pct),
        total_holders = COALESCE(${rug.totalHolders}, total_holders),
        rugcheck_normalised = COALESCE(${rug.normalised}, rugcheck_normalised),
        rug_full_at = now()
      WHERE mint = ${mint}`);
    filled += 1;
  }
  return filled;
}

/**
 * Re-derive the current price/MC/gain and the peak gain for specific locks from tokens (no provider calls).
 * The peak price/MC only ever rise (also when OHLCV raised them first). Same expressions as syncConf80.
 */
export async function refreshLockStats(db: AppDb, mints: string[]): Promise<number> {
  const safe = [...new Set(mints)].filter((m) => MINT_RE.test(m));
  if (!safe.length) return 0;
  const list = safe.map((m) => `'${m}'`).join(",");
  const rows = asRows<{ n: unknown }>(await db.execute(sql.raw(`
    WITH upd AS (
      UPDATE conf80_locks c SET
        cur_price_usd = CASE WHEN ${PRICE_OBS_SQL} THEN t.last_price_usd ELSE c.cur_price_usd END,
        cur_mcap_usd = CASE WHEN ${MCAP_OBS_SQL} THEN t.last_mcap_usd ELSE c.cur_mcap_usd END,
        gain_pct = ${GAIN_SQL}, gain_observed_at=${GAIN_AT_SQL}, gain_basis=${GAIN_BASIS_SQL},
        peak_price_usd = CASE
          WHEN ${PRICE_PEAK_SQL} THEN t.last_price_usd
          ELSE c.peak_price_usd
        END,
        peak_mcap_usd = CASE
          WHEN ${MCAP_PEAK_SQL} THEN t.last_mcap_usd
          ELSE c.peak_mcap_usd
        END,
        peak_gain_pct = ${PEAK_GAIN_SQL},
        peak_at = ${PEAK_AT_SQL},
          current_receipt_at = ${CURRENT_RECEIPT_SQL},
          peak_price_observed_at = CASE WHEN ${PRICE_PEAK_SQL} THEN t.price_at ELSE c.peak_price_observed_at END,
          peak_mcap_observed_at = CASE WHEN ${MCAP_PEAK_SQL} THEN t.mcap_at ELSE c.peak_mcap_observed_at END,
          hit_2x_at = ${HIT_2X_SQL},
        last_updated_at = now()
      FROM tokens t
      WHERE t.mint = c.mint AND c.mint IN (${list})
        AND (
          ${PRICE_OBS_SQL}
          OR ${MCAP_OBS_SQL}
          OR (${GAIN_SQL}) IS DISTINCT FROM c.gain_pct
          OR ${PRICE_PEAK_SQL}
          OR ${MCAP_PEAK_SQL}
          OR (${PEAK_GAIN_SQL}) IS DISTINCT FROM c.peak_gain_pct
        )
      RETURNING c.mint,c.locked_at,c.peak_mcap_usd,c.peak_price_usd,c.peak_at
    ), fresh AS (
      UPDATE fresh_lifecycle_entries f SET peak_mc=GREATEST(f.peak_mc,u.peak_mcap_usd),peak_price=GREATEST(f.peak_price,u.peak_price_usd),
        peak_at=CASE WHEN u.peak_price_usd>COALESCE(f.peak_price,0) OR (f.peak_price IS NULL AND u.peak_mcap_usd>COALESCE(f.peak_mc,0)) THEN u.peak_at ELSE f.peak_at END
      FROM upd u WHERE f.mint=u.mint AND f.locked_at=u.locked_at RETURNING f.mint
    )
    SELECT COUNT(*)::int AS n FROM upd`)));
  return num(rows[0]?.n) ?? 0;
}

export type Conf80Row = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  lockedAt: string | null;
  entryConfidence: number;
  curConfidence: number | null;
  minConfidence: number | null;
  entryPriceUsd: number | null;
  entryMcapUsd: number | null;
  curMcapUsd: number | null;
  peakMcapUsd: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  late: boolean;
  conviction: boolean;
  entrySafety: number | null;
  entryMomentum: number | null;
  entryFlow: number | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  launchpad: string | null;
  venue: string | null;
  createdAt: string | null;
  gmgnAt: string | null;
  metrics: Partial<GmgnMetrics> | null;
  /** Locked before (see conf80_lock_ledger): listed, but excluded from the summary stats. */
  relock: boolean;
  postLockBackfill?: unknown;
  aPlusAtLock: boolean | null;
};

export { LATE_MCAP_USD, MAX_MCAP_USD } from "@/lib/market-bands";

export type Conf80Hit = { label: string; count: number; pct: number };

export type Conf80Summary = {
  /** First locks only (re-locks excluded from every stat below). */
  count: number;
  relocks: number;
  inProfit: number;
  inProfitPct: number;
  hits: Conf80Hit[];
  now: { max: number | null; min: number | null; median: number | null };
  peak: { max: number | null; min: number | null; median: number | null };
  bands: { label: string; count: number; hit2x: number; medianPeak: number | null }[];
  rows: Conf80Row[];
};

const HIT_LEVELS: { label: string; min: number }[] = [
  { label: "+25%", min: 25 },
  { label: "+50%", min: 50 },
  { label: "2x", min: 100 },
  { label: "3x", min: 200 },
  { label: "5x", min: 400 },
  { label: "10x", min: 900 },
];

export async function conf80Summary(db: AppDb): Promise<Conf80Summary> {
  const raw = asRows<Record<string, unknown>>(
    await db.execute(sql.raw(`
      SELECT c.mint, COALESCE(c.symbol, t.symbol) AS symbol, t.name, t.image_url, c.locked_at,
             c.entry_confidence, c.cur_confidence, c.min_confidence, c.entry_price_usd,
             c.entry_mcap_usd, c.cur_mcap_usd, c.peak_mcap_usd, c.gain_pct, c.peak_gain_pct,
             CASE WHEN ${atLockGMGN} THEN c.entry_safety END entry_safety,
             CASE WHEN ${atLockGMGN} THEN c.entry_momentum END entry_momentum,
             CASE WHEN ${atLockGMGN} THEN c.entry_flow END entry_flow,
             ${postLockBackfill} post_lock_backfill, t.venue, t.first_seen_at, t.gmgn_at,
             t.gmgn - 'src' - 'at' AS gmgn, c.relock, ${atLockPlus} a_plus_at_lock
      FROM conf80_locks c
      LEFT JOIN tokens t ON t.mint = c.mint
      ${backfillJoin}
      WHERE NOT ${quarantinedPeak("c")}
      ORDER BY c.peak_gain_pct DESC NULLS LAST, c.gain_pct DESC NULLS LAST, c.locked_at DESC
    `)),
  );
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const rows: Conf80Row[] = raw.map((row) => {
    const g = row.gmgn && typeof row.gmgn === "object" ? (row.gmgn as Partial<GmgnMetrics> & Record<string, unknown>) : null;
    const entryMcap = num(row.entry_mcap_usd);
    const created = g?.createdAt ? new Date(Number(g.createdAt) * 1000).toISOString() : iso(row.first_seen_at);
    return {
      mint: String(row.mint),
      symbol: (row.symbol as string | null) ?? null,
      name: (row.name as string | null) ?? null,
      imageUrl: (row.image_url as string | null) ?? null,
      lockedAt: iso(row.locked_at),
      entryConfidence: num(row.entry_confidence) ?? 0,
      curConfidence: num(row.cur_confidence),
      minConfidence: num(row.min_confidence),
      entryPriceUsd: num(row.entry_price_usd),
      entryMcapUsd: entryMcap,
      curMcapUsd: num(row.cur_mcap_usd),
      peakMcapUsd: num(row.peak_mcap_usd),
      gainPct: num(row.gain_pct),
      peakGainPct: num(row.peak_gain_pct),
      late: mcapFlags(entryMcap).late,
      conviction: mcapFlags(entryMcap).conviction,
      entrySafety: num(row.entry_safety),
      entryMomentum: num(row.entry_momentum),
      entryFlow: num(row.entry_flow),
      safety: num(g?.safety),
      momentum: num(g?.momentum),
      flow: num(g?.flow),
      launchpad: (g?.launchpad as string | null | undefined) ?? launchpadFromMint(String(row.mint)),
      venue: (row.venue as string | null) ?? (g?.exchange as string | null | undefined) ?? null,
      createdAt: created,
      gmgnAt: iso(row.gmgn_at),
      metrics: g,
      relock: row.relock === true || row.relock === "t",
      postLockBackfill: row.post_lock_backfill,
      aPlusAtLock: row.a_plus_at_lock == null ? null : row.a_plus_at_lock === true || row.a_plus_at_lock === "t",
    };
  }).filter((r) => !exceedsMaxMcap(r.curMcapUsd, r.entryMcapUsd));
  const all = rows;
  const firsts = all.filter((r) => !r.relock);
  const gains = firsts.map((r) => r.gainPct).filter((n): n is number => n != null);
  const peaks = firsts.map((r) => r.peakGainPct).filter((n): n is number => n != null);
  const count = firsts.length;
  let inProfit = 0;
  let resolved = 0;
  for (const r of firsts) {
    const stopped = isBelowDeadMc(r.curMcapUsd);
    const peakMc = r.peakMcapUsd ?? (r.entryMcapUsd != null && r.peakGainPct != null ? r.entryMcapUsd * (1 + r.peakGainPct / 100) : null);
    const outcome = winRateOutcome({ entry: r.entryMcapUsd, peak: peakMc, current: r.curMcapUsd, stopped, hit2x: (r.peakGainPct ?? -1) >= 100 });
    if (outcome === "win" || outcome === "loss") {
      resolved += 1;
      if (outcome === "win") inProfit += 1;
    }
  }
  const hits = HIT_LEVELS.map(({ label, min }) => {
    const hitCount = peaks.filter((n) => n >= min).length;
    return { label, count: hitCount, pct: count ? (hitCount / count) * 100 : 0 };
  });
  return {
    count,
    relocks: all.length - firsts.length,
    inProfit,
    inProfitPct: resolved ? (inProfit / resolved) * 100 : 0,
    hits,
    now: {
      max: gains.length ? Math.max(...gains) : null,
      min: gains.length ? Math.min(...gains) : null,
      median: median(gains),
    },
    peak: {
      max: peaks.length ? Math.max(...peaks) : null,
      min: peaks.length ? Math.min(...peaks) : null,
      median: median(peaks),
    },
    bands: MCAP_BANDS.map(({ key, label }) => ({
      label,
      list: firsts.filter((r) => (key === "early" ? !r.late && !r.conviction : key === "late" ? r.late : r.conviction)),
    })).map(({ label, list }) => ({
      label,
      count: list.length,
      hit2x: list.filter((r) => (r.peakGainPct ?? -1) >= 100).length,
      medianPeak: median(list.map((r) => r.peakGainPct).filter((n): n is number => n != null)),
    })),
    rows,
  };
}

/** Launchpad guess from the vanity suffix when GMGN has not seen the token. */
function launchpadFromMint(mint: string): string | null {
  if (mint.endsWith("pump")) return "Pump.fun";
  if (mint.endsWith("bonk")) return "Bonk";
  if (mint.endsWith("BAGS")) return "Bags";
  if (mint.endsWith("moon")) return "Moonshot";
  return null;
}

