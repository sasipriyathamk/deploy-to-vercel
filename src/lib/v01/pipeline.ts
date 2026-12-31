import {stampSnapshotReceipt,trueMarketCap,marketReceiptPatch} from "@/lib/logic/market-receipt.mjs";
/**
 * Pipzo V0.1 own pipeline (pipzo schema only for writes).
 *
 * 1. Discover: tokens whose FIRST buy by any enabled pipzo.selected_wallets wallet is at/after
 *    GREATEST(pipzo.config.start_at, that wallet's added_at). Historical Keel tokens never enter.
 * 2. Poll: dedicated DexScreener price/MC/liquidity polling (same free source + provider gate Keel uses,
 *    30 mints per call) into pipzo.tokens / pipzo.quotes. Never writes public.*.
 * 3. Lock: the same Conf80 conditions Keel uses (confidence > 80, vetoes, MC <= max, fresh MC >= $11K,
 *    holder-data hold), evaluated against OUR OWN fresh MC, writing OUR OWN locked_at and entry MC.
 * Keel reads (public.*) are read-only.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { preferGraduatedPools, providerFetch, snapshotFromPairs } from "@/lib/market";
import { CONF80_MIN_MCAP_USD, MAX_MCAP_USD, CONF80_MCAP_FRESH_MIN } from "@/lib/market-bands";
import { CONF80_LOCK_VETO_SQL, INSIDER_COUNT_NEEDS_SHARE } from "@/lib/logic/lock-vetoes";

export const PIPZO_SMOKE_MINT = "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC";
const DEX_BATCH = 30;
const MAX_POLL_MINTS = 300;

import { HOLDERS_KNOWN_SQL } from "@/lib/conf80/book";

/** Selected-wallet buys with the earliest buy per mint, restricted to buys after each wallet's effective start. */
const BUYS_CTE = `
  cfg AS (SELECT value::timestamptz AS start_at FROM pipzo.config WHERE key = 'start_at'),
  sel AS (
    SELECT sw.address, GREATEST(sw.added_at, (SELECT start_at FROM cfg)) AS eff_start
    FROM pipzo.selected_wallets sw WHERE sw.enabled = true
  ),
  buys AS (
    SELECT r.mint, r.wallet, COALESCE(r.block_time, r.ingested_at) AS buy_at, ABS(COALESCE(r.sol_delta, 0)) AS sol
    FROM public.raw_events r JOIN sel s ON s.address = r.wallet
    WHERE r.side = 'buy' AND COALESCE(r.err, false) = false AND r.mint IS NOT NULL
    UNION ALL
    SELECT t.mint, t.sniper_wallet, t.sniper_buy_at, ABS(COALESCE(t.sniper_buy_sol, 0))
    FROM public.tokens t JOIN sel s ON s.address = t.sniper_wallet
    WHERE t.sniper_buy_at IS NOT NULL
  ),
  first_buy AS (
    SELECT DISTINCT ON (b.mint) b.mint, b.wallet, b.buy_at, b.sol
    FROM buys b ORDER BY b.mint, b.buy_at ASC NULLS LAST
  )
`;

export async function discoverPipzoTokens(db: AppDb): Promise<number> {
  const rows = asRows<{ mint: string }>(await db.execute(sql.raw(`
    WITH ${BUYS_CTE}
    INSERT INTO pipzo.tokens (mint, symbol, first_wallet, first_buy_at, first_buy_sol)
    SELECT f.mint, t.symbol, f.wallet, f.buy_at, NULLIF(f.sol, 0)
    FROM first_buy f
    JOIN sel s ON s.address = f.wallet
    LEFT JOIN public.tokens t ON t.mint = f.mint
    WHERE f.buy_at >= s.eff_start
      AND f.mint <> '${PIPZO_SMOKE_MINT}'
    ON CONFLICT (mint) DO NOTHING
    RETURNING mint
  `)));
  return rows.length;
}

type Snap = ReturnType<typeof snapshotFromPairs>;

export async function pollPipzoPrices(db: AppDb, deadline: number): Promise<{ polled: number; dexCalls: number; quotes: number; requested:number; attempted:number; failed:number; deferred:number }> {
  const mints = asRows<{ mint: string }>(await db.execute(sql`
    SELECT p.mint FROM pipzo.tokens p
    WHERE NOT (p.below_5k_at IS NOT NULL AND p.below_5k_at < now() - interval '6 hours')
    ORDER BY p.last_poll_at ASC NULLS FIRST, p.first_buy_at DESC
    LIMIT ${MAX_POLL_MINTS}
  `)).map((r) => r.mint);
  let polled = 0, dexCalls = 0, quotes = 0, attempted=0, failed=0;
  for (let i = 0; i < mints.length && Date.now() + 8_000 < deadline; i += DEX_BATCH) {
    const batch = mints.slice(i, i + DEX_BATCH);
    attempted+=batch.length;
    // last_poll_at is attempt cadence, not a successful quote timestamp; rotate
    // an unsuccessful batch as well, preserving price_at and historical evidence.
    await db.execute(sql`UPDATE pipzo.tokens SET last_poll_at=now()
      WHERE mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(batch)}::jsonb))`);
    let pairs: Parameters<typeof snapshotFromPairs>[1];
    try {
      const res = await providerFetch(db, "dexscreener", `https://api.dexscreener.com/tokens/v1/solana/${batch.join(",")}`, { deadline: deadline - 3_000 });
      dexCalls += 1;
      if (!res.ok) {failed+=batch.length;break;}
      const body = (await res.json()) as unknown;
      if (!Array.isArray(body)) {failed+=batch.length;break;}
      pairs = body as Parameters<typeof snapshotFromPairs>[1];
    } catch {
      failed+=batch.length;
      break;
    }
    // CRY-224: /tokens/v1 can return only the dead pumpfun curve pair of a graduated token; use the real pool.
    pairs = await preferGraduatedPools(db, batch, pairs, deadline - 3_000);
    if (Date.now() + 2_000 >= deadline) {failed+=batch.length;break;}
    const at = new Date().toISOString();
    const rows = batch.map((mint) => {
      const raw: Snap = snapshotFromPairs(mint, pairs);
      const s=stampSnapshotReceipt(raw,mint,"pool",raw.observedAt?Date.parse(raw.observedAt):Date.parse(at));
      const r=marketReceiptPatch(s,mint);
      return {
        mint,
        price:r.marketReceipt?.fields.price??null,
        mcap:trueMarketCap(r.marketReceipt),
        liq:r.marketReceipt?.fields.liq??null,receipt:r.marketReceipt,
        at:s.observedAt??at,
      };
    });
    const priced = rows.filter((r) => r.price != null || r.mcap != null);
    failed+=batch.length-priced.length;
    if (!priced.length) continue;
    const json = JSON.stringify(priced);
    await db.execute(sql`
      UPDATE pipzo.tokens p SET
        last_price_usd = v.price,
        last_mcap_usd = v.mcap,
        last_liq_usd = v.liq,
        price_at = v.at,
        price_source = 'dexscreener', market_receipt=v.receipt,
        first_buy_mcap_usd = COALESCE(p.first_buy_mcap_usd, v.mcap),
        first_buy_price_usd = COALESCE(p.first_buy_price_usd, v.price),
        peak_mcap_usd = CASE WHEN p.locked_at IS NOT NULL AND v.at>p.locked_at AND v.mcap IS NOT NULL THEN GREATEST(COALESCE(p.peak_mcap_usd, 0), v.mcap) ELSE p.peak_mcap_usd END,
        peak_at = CASE WHEN p.locked_at IS NOT NULL AND v.at>p.locked_at AND v.mcap IS NOT NULL AND v.mcap > COALESCE(p.peak_mcap_usd, 0) THEN v.at ELSE p.peak_at END,
        min_mcap_usd = CASE WHEN p.locked_at IS NOT NULL AND v.at>p.locked_at AND v.mcap IS NOT NULL THEN LEAST(COALESCE(p.min_mcap_usd, v.mcap), v.mcap) ELSE p.min_mcap_usd END,
        hit_2x_at = CASE WHEN p.locked_at IS NOT NULL AND v.at>p.locked_at AND p.hit_2x_at IS NULL AND p.entry_mcap_usd > 0
                          AND v.mcap >= 2 * p.entry_mcap_usd THEN v.at ELSE p.hit_2x_at END,
        below_5k_at = CASE WHEN v.mcap IS NULL THEN p.below_5k_at WHEN v.mcap < 5000 THEN COALESCE(p.below_5k_at, v.at) ELSE NULL END,
        updated_at = now()
      FROM jsonb_to_recordset(${json}::jsonb) AS v(mint text, price float8, mcap float8, liq float8, at timestamptz,receipt jsonb)
      WHERE p.mint = v.mint AND (p.price_at IS NULL OR p.price_at<v.at)
    `);
    await db.execute(sql`
      INSERT INTO pipzo.quotes (mint, observed_at, price_usd, mcap_usd, liq_usd, source)
      SELECT mint, at, price, mcap, liq, 'dexscreener'
      FROM jsonb_to_recordset(${json}::jsonb) AS v(mint text, price float8, mcap float8, liq float8, at timestamptz)
    `);
    polled += priced.length;
    quotes += priced.length;
  }
  return { polled, dexCalls, quotes, requested:mints.length,attempted,failed,deferred:mints.length-attempted };
}

/** Our own Conf80-equivalent lock, using OUR fresh MC. Mirrors Keel's syncConf80 conditions. */
export async function evaluatePipzoLocks(db: AppDb): Promise<number> {
  const freshOwn = `(CASE WHEN p.market_receipt->>'status'='valid' AND p.market_receipt->>'v'='1'
    AND p.market_receipt->>'mint'=p.mint AND p.market_receipt->>'baseMint'=p.mint AND p.market_receipt->>'scope'='pool'
    AND NULLIF(p.market_receipt->>'pool','') IS NOT NULL AND p.market_receipt->>'capOrigin'='dexscreener.marketCap'
    AND jsonb_typeof(p.market_receipt->'observedAt')='number' AND jsonb_typeof(p.market_receipt->'receivedAt')='number'
    AND jsonb_typeof(p.market_receipt#>'{fields,mc}')='number'
    AND jsonb_typeof(p.market_receipt#>'{fields,price}') IN ('number','null')
    AND jsonb_typeof(p.market_receipt#>'{fields,liq}') IN ('number','null')
    THEN p.last_mcap_usd>0
    AND p.last_mcap_usd=(p.market_receipt#>>'{fields,mc}')::float8
    AND p.last_price_usd IS NOT DISTINCT FROM (p.market_receipt#>>'{fields,price}')::float8
    AND p.last_liq_usd IS NOT DISTINCT FROM (p.market_receipt#>>'{fields,liq}')::float8
    AND p.price_at BETWEEN now()-interval '${CONF80_MCAP_FRESH_MIN} minutes' AND now()
    AND abs(extract(epoch from p.price_at)*1000-(p.market_receipt->>'observedAt')::numeric)<1
    AND p.market_receipt->>'observedAt'=p.market_receipt->>'receivedAt' ELSE false END)`;
  const base = `p.locked_at IS NULL
    AND t.confidence > 80
    AND (p.last_mcap_usd IS NULL OR p.last_mcap_usd <= ${MAX_MCAP_USD})
    AND ${CONF80_LOCK_VETO_SQL}`;

  const locked = asRows<{ mint: string }>(await db.execute(sql.raw(`
    UPDATE pipzo.tokens p SET
      locked_at = now(),
      entry_mcap_usd = p.last_mcap_usd,
      entry_price_usd = p.last_price_usd,
      entry_liq_usd = p.last_liq_usd, entry_market_receipt=p.market_receipt,
      entry_confidence = t.confidence,
      entry_momentum = CASE WHEN t.gmgn ? 'momentum' THEN (t.gmgn->>'momentum')::float8 END,
      lock_mcap_source = 'pipzo_poll',
      waited_lock = (p.ready_at IS NOT NULL),
      peak_mcap_usd = p.last_mcap_usd,
      peak_at = now(),
      min_mcap_usd = p.last_mcap_usd,
      updated_at = now()
    FROM public.tokens t
    WHERE t.mint = p.mint
      AND ${base}
      AND ${freshOwn}
      AND p.last_mcap_usd >= ${CONF80_MIN_MCAP_USD}
      AND (${HOLDERS_KNOWN_SQL} OR (p.holders_pending_at <= now() - interval '10 minutes'
        AND COALESCE(t.rug_insiders, 0) < ${INSIDER_COUNT_NEEDS_SHARE}))
    RETURNING p.mint
  `)));

  await db.execute(sql.raw(`
    UPDATE pipzo.tokens p SET
      ready_at = COALESCE(p.ready_at, now()),
      ready_reason = CASE WHEN NOT ${freshOwn} THEN 'mcap_unknown'
                          WHEN p.last_mcap_usd < ${CONF80_MIN_MCAP_USD} THEN 'below_min'
                          ELSE 'holders_pending' END,
      holders_pending_at = CASE WHEN ${HOLDERS_KNOWN_SQL} THEN p.holders_pending_at ELSE COALESCE(p.holders_pending_at, now()) END,
      updated_at = now()
    FROM public.tokens t
    WHERE t.mint = p.mint
      AND ${base}
      AND (NOT ${freshOwn} OR p.last_mcap_usd < ${CONF80_MIN_MCAP_USD} OR NOT ${HOLDERS_KNOWN_SQL})
  `));
  return locked.length;
}

export async function runPipzoPipeline(db: AppDb, deadline = Date.now() + 50_000) {
  const t0 = Date.now();
  const discovered = await discoverPipzoTokens(db);
  const poll = await pollPipzoPrices(db, deadline);
  const locked = await evaluatePipzoLocks(db);
  // Preserve historical rows; no automatic cleanup during stabilization.
  const out = { discovered, ...poll, locked, ms: Date.now() - t0 };
  await db.execute(sql`
    INSERT INTO pipzo.runs (discovered, polled, dex_calls, locked, quotes_written, ms)
    VALUES (${discovered}, ${poll.polled}, ${poll.dexCalls}, ${locked}, ${poll.quotes}, ${out.ms})
  `).catch(() => undefined);
  return out;
}
