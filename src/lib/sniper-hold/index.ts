/**
 * Sniper hold lane.
 *
 * Legacy lane, disabled by default after owner retirement. Set KEEL_SNIPER_HOLD_ENABLED=1
 * to restore future holds; previously released rows are not re-held or reset.
 * A wallet with wallets.role = 'sniper_source' (Seed sniper) only brings tokens in. A token it pushes
 * that no other enabled wallet has bought is held: tokens.sniper_hold = true, status stays 'seen',
 * no enrich_t0, so it is not scored, not locked, not alerted, and hidden from the main feed.
 *
 * A held token is promoted (sniper_hold = false + enrich_t0) when
 *   - any other enabled, non-sniper wallet buys it, or
 *   - a cheap batched DexScreener recheck sees market cap >= SNIPER_PROMOTE_MCAP_USD ($11K, the Conf80 lock minimum).
 * Sniper buys never count toward the Multi Intel / smart-wallet count (see multi-intel).
 * Pipzo reads raw_events and public.tokens rows directly and is not changed.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { enqueueMintJobIfAbsent } from "@/lib/db/repo";
import { getDexSnapshots } from "@/lib/market";

export const SNIPER_ROLE = "sniper_source";
/** Conf80 locks need MC >= $11K, and "dust" is peak MC < $11K, so this gate lets no dust through by definition. */
export const SNIPER_PROMOTE_MCAP_USD = 11_000;
const RECHECK_BATCH = 300;
const DEX_BATCH = 30;
/** Old holds drain via the normal durable queue, never direct provider calls. */
export const RETIRED_RELEASE_BATCH = 40;
export const RETIRED_RECENT_SLICE = 20;
/** A small, separately bounded lane for current rank evidence. No new market polling. */
export const RETIRED_RANK_BATCH = 6;
export const RETIRED_RANK_ENRICH_HIGH_WATER = 12;
/** Historical backlog only: leave normal discovery admission untouched. */
export const RETIRED_OPEN_QUEUE_HIGH_WATER = 600;
export const sniperHoldEnabled = (env = process.env) => env.KEEL_SNIPER_HOLD_ENABLED === "1";

/** True when this wallet is a sniper_source. */
export async function isSniperSource(db: AppDb, wallet: string | null | undefined): Promise<boolean> {
  if (!wallet) return false;
  const rows = asRows<{ ok: boolean }>(await db.execute(sql`
    SELECT true AS ok FROM wallets WHERE address = ${wallet} AND role = ${SNIPER_ROLE} LIMIT 1`));
  return rows.length > 0;
}

/** True when some enabled wallet other than a sniper_source has bought this mint. */
async function otherEnabledBuyer(db: AppDb, mint: string): Promise<boolean> {
  const rows = asRows<{ ok: boolean }>(await db.execute(sql`
    SELECT true AS ok FROM raw_events r
    JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM ${SNIPER_ROLE}
    WHERE r.mint = ${mint} AND r.side = 'buy' AND NOT COALESCE(r.err, false)
    LIMIT 1`));
  return rows.length > 0;
}

export async function isSniperHeld(db: AppDb, mint: string): Promise<boolean> {
  const rows = asRows<{ sniper_hold: boolean }>(await db.execute(sql`SELECT sniper_hold FROM tokens WHERE mint = ${mint}`));
  return rows[0]?.sniper_hold === true;
}

/**
 * Called right after a new token row is inserted by wallet discovery.
 * Holds it when the discovering wallet is a sniper_source and no other enabled wallet has bought it.
 * Returns true when the token is held (caller must not enqueue enrich_t0).
 */
export async function holdIfSniperOnly(db: AppDb, mint: string, wallet: string | null | undefined): Promise<boolean> {
  if (!sniperHoldEnabled()) return false;
  if (!(await isSniperSource(db, wallet))) return false;
  if (await otherEnabledBuyer(db, mint)) return false;
  await db.execute(sql`UPDATE tokens SET sniper_hold = true, sniper_hold_at = now()
    WHERE mint = ${mint} AND status = 'seen' AND NOT sniper_hold AND sniper_promoted_at IS NULL`);
  return isSniperHeld(db, mint);
}

/** Atomic release + queue insertion. A crash or failed enqueue rolls back the release;
 * pending/running work is preserved rather than reset or duplicated. */
export async function promoteHeld(db: AppDb, mint: string, reason: "wallet" | "mcap" | "owner_hold_retired"): Promise<boolean> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    WITH released AS (
      UPDATE tokens SET sniper_hold = false, sniper_promoted_at = now(), sniper_promote_reason = ${reason}
      WHERE mint = ${mint} AND sniper_hold
      RETURNING mint
    ), queued AS (
      INSERT INTO pipeline_jobs(type, payload, run_after, status, attempts)
      SELECT 'enrich_t0', jsonb_build_object('mint', r.mint), now(), 'pending', 0 FROM released r
      WHERE NOT EXISTS (
        SELECT 1 FROM pipeline_jobs j WHERE j.type = 'enrich_t0'
        AND j.payload->>'mint' = r.mint AND j.status IN ('pending','running')
      )
      ON CONFLICT (type, (payload->>'mint')) WHERE status = 'pending' AND payload ? 'mint' DO NOTHING
      RETURNING id
    )
    SELECT mint FROM released`));
  return rows.length > 0;
}

/** Recent held tokens get half the batch, oldest backlog the rest; unused recent
 * capacity is filled by older rows. Skip batch work when the ordinary queue is full.
 * The existing pipeline drain lease serializes sweeps. Parallel workers skip locked token rows. Queue
 * and release are one SQL transaction, retaining original first-seen and hold timestamps. */
export async function releaseRetiredHeld(db: AppDb): Promise<number> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    WITH capacity AS MATERIALIZED (
      SELECT greatest(0,least(${RETIRED_RELEASE_BATCH},${RETIRED_OPEN_QUEUE_HIGH_WATER}-count(*)::int)) AS n
      FROM pipeline_jobs WHERE type IN ('parse','parse_rpc','enrich_t0') AND status IN ('pending','running')
    ), rank_capacity AS MATERIALIZED (
      SELECT greatest(0,least(${RETIRED_RANK_BATCH},${RETIRED_RANK_ENRICH_HIGH_WATER}-count(*)::int)) AS n
      FROM pipeline_jobs WHERE type='enrich_t0' AND status IN ('pending','running')
    ), latest_rank AS MATERIALIZED (
      SELECT DISTINCT ON(s.mint) s.mint,s.observed_at,s.mcap_usd,s.liq_usd
      FROM token_score_history s JOIN tokens t ON t.mint=s.mint AND t.sniper_hold AND t.status='seen'
      WHERE s.source='rank' AND s.observed_at BETWEEN now()-interval '15 minutes' AND now()
      ORDER BY s.mint,s.observed_at DESC,s.id DESC
    ), hot AS MATERIALIZED (
      SELECT t.mint FROM latest_rank r JOIN tokens t ON t.mint=r.mint
      WHERE t.sniper_hold AND t.status='seen' AND r.mcap_usd BETWEEN 11000 AND 15000000 AND r.liq_usd>=8500
      AND NOT EXISTS(SELECT 1 FROM market_quote_quarantine q WHERE q.mint=r.mint AND q.observed_at=r.observed_at)
      ORDER BY r.observed_at DESC,r.mint
      LIMIT (SELECT n FROM rank_capacity) FOR UPDATE OF t SKIP LOCKED
    ), recent AS MATERIALIZED (
      SELECT mint FROM tokens WHERE sniper_hold AND first_seen_at >= now() - interval '24 hours'
        AND NOT EXISTS(SELECT 1 FROM hot h WHERE h.mint=tokens.mint)
      ORDER BY first_seen_at DESC, mint ASC
      LIMIT (SELECT greatest(0,least(n,${RETIRED_RECENT_SLICE},${RETIRED_RELEASE_BATCH}-(SELECT count(*)::int FROM hot))) FROM capacity)
      FOR UPDATE SKIP LOCKED
    ), oldest AS MATERIALIZED (
      SELECT t.mint FROM tokens t WHERE t.sniper_hold AND NOT EXISTS (SELECT 1 FROM recent r WHERE r.mint=t.mint)
        AND NOT EXISTS(SELECT 1 FROM hot h WHERE h.mint=t.mint)
      ORDER BY t.sniper_hold_at ASC NULLS FIRST, t.mint ASC
      LIMIT (SELECT greatest(0,least(n,${RETIRED_RELEASE_BATCH}-(SELECT count(*)::int FROM hot))-(SELECT count(*)::int FROM recent)) FROM capacity)
      FOR UPDATE SKIP LOCKED
    ), batch AS (
      SELECT mint,true AS rank_recovery FROM hot UNION ALL SELECT mint,false FROM recent UNION ALL SELECT mint,false FROM oldest
    ), released AS (
      UPDATE tokens t SET sniper_hold = false, sniper_promoted_at = now(),
        sniper_promote_reason = CASE WHEN b.rank_recovery THEN 'owner_hold_retired_rank' ELSE 'owner_hold_retired' END
      FROM batch b WHERE t.mint = b.mint AND t.sniper_hold RETURNING t.mint,b.rank_recovery
    ), queued AS (
      INSERT INTO pipeline_jobs(type, payload, run_after, status, attempts)
      SELECT 'enrich_t0', jsonb_build_object('mint', r.mint) || CASE WHEN r.rank_recovery THEN '{"origin":"retired_rank"}'::jsonb ELSE '{}'::jsonb END, now(), 'pending', 0 FROM released r
      WHERE NOT EXISTS (
        SELECT 1 FROM pipeline_jobs j WHERE j.type = 'enrich_t0'
        AND j.payload->>'mint' = r.mint AND j.status IN ('pending','running')
      )
      ON CONFLICT (type, (payload->>'mint')) WHERE status = 'pending' AND payload ? 'mint' DO NOTHING
      RETURNING id
    )
    SELECT mint FROM released`));
  return rows.length;
}

/**
 * Called for every wallet trade on a token. If the token is held and this trade is a buy by an
 * enabled non-sniper wallet, promote it. Returns true while the token is still held (caller skips follow-ups).
 */
export async function onTradeForHeld(db: AppDb, mint: string, wallet: string | null | undefined, side: string): Promise<boolean> {
  if (!(await isSniperHeld(db, mint))) return false;
  if (!sniperHoldEnabled()) {
    // Existing held mint reappeared in normal ingestion. One mint only, no
    // additional buyer/market-cap condition, and atomic durable enqueue.
    await promoteHeld(db, mint, "owner_hold_retired");
    return false;
  }
  if (side === "buy" && wallet) {
    const rows = asRows<{ ok: boolean }>(await db.execute(sql`
      SELECT true AS ok FROM wallets
      WHERE address = ${wallet} AND enabled AND role IS DISTINCT FROM ${SNIPER_ROLE} LIMIT 1`));
    if (rows.length) {
      await promoteHeld(db, mint, "wallet");
      return false;
    }
  }
  return true;
}

/** Promote held tokens that any other enabled non-sniper wallet has bought (catches buys that skipped discovery). */
async function promoteByWallet(db: AppDb): Promise<number> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    UPDATE tokens t SET sniper_hold = false, sniper_promoted_at = now(), sniper_promote_reason = 'wallet'
    WHERE t.sniper_hold AND EXISTS (
      SELECT 1 FROM raw_events r
      JOIN wallets w ON w.address = r.wallet AND w.enabled AND w.role IS DISTINCT FROM ${SNIPER_ROLE}
      WHERE r.mint = t.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false))
    RETURNING t.mint`));
  for (const r of rows) await enqueueMintJobIfAbsent(db, "enrich_t0", r.mint);
  return rows.length;
}

/**
 * Cheap recheck of held tokens: oldest-checked first, up to RECHECK_BATCH per run, DexScreener batches of 30
 * (free, same source and cache Keel already uses; no Helius). Promotes when MC >= $11K.
 */
export async function runSniperHoldStep(
  db: AppDb,
  deadline = Date.now() + 15_000,
): Promise<{ checked: number; promotedMcap: number; promotedWallet: number; promotedRetired: number; held: number }> {
  if (!sniperHoldEnabled()) {
    const promotedRetired = Date.now() < deadline ? await releaseRetiredHeld(db) : 0;
    const held = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens WHERE sniper_hold`))[0]?.n ?? 0;
    return { checked: 0, promotedMcap: 0, promotedWallet: 0, promotedRetired, held: Number(held) };
  }
  const promotedWallet = await promoteByWallet(db);
  let checked = 0;
  let promotedMcap = 0;
  const mints = asRows<{ mint: string }>(await db.execute(sql`
    SELECT mint FROM tokens WHERE sniper_hold
    ORDER BY sniper_hold_checked_at ASC NULLS FIRST, sniper_hold_at ASC NULLS FIRST
    LIMIT ${RECHECK_BATCH}`)).map((r) => r.mint);
  for (let i = 0; i < mints.length && Date.now() < deadline; i += DEX_BATCH) {
    const batch = mints.slice(i, i + DEX_BATCH);
    let snaps: Awaited<ReturnType<typeof getDexSnapshots>>;
    try {
      snaps = await getDexSnapshots(db, batch, { deadline: deadline - 1_000 });
    } catch (error) {
      console.warn("[keel] sniper hold recheck skipped", error instanceof Error ? error.message.slice(0, 120) : "error");
      break;
    }
    for (const mint of batch) {
      const mc = snaps.get(mint)?.mcapUsd;
      const mcap = typeof mc === "number" && Number.isFinite(mc) && mc > 0 ? mc : null;
      await db.execute(sql`UPDATE tokens SET sniper_hold_checked_at = now(),
        sniper_hold_mcap_usd = COALESCE(${mcap}, sniper_hold_mcap_usd) WHERE mint = ${mint} AND sniper_hold`);
      checked += 1;
      if (mcap != null && mcap >= SNIPER_PROMOTE_MCAP_USD && (await promoteHeld(db, mint, "mcap"))) promotedMcap += 1;
    }
  }
  const held = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM tokens WHERE sniper_hold`))[0]?.n ?? 0;
  return { checked, promotedMcap, promotedWallet, promotedRetired: 0, held: Number(held) };
}
