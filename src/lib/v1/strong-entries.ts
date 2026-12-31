/**
 * Pipzo V1 STRONG entry snapshots (pipzo.strong_entries_v1).
 *
 * - captureStrongEntries: evaluates every active Pipzo V1 token with the same combined read the /v1 page
 *   shows (cached intel only, 0 external calls) and stores ONE row the first time a token is STRONG.
 *   Repeats and later re-entries are ignored (partial unique index on mint where entry_kind = 'first').
 *   Held Seed sniper tokens (public.tokens.sniper_hold) and the smoke mint are never recorded.
 * - updateStrongEntryOutcomes: fills max MC / multiple after entry, hit 1.5x / 2x, died, last MC.
 * - Writes only pipzo.strong_entries_v1. Reads public.* read-only.
 * Called from the existing every-minute /api/cron/pipzo-v01 cron, so it does not depend on page loads.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { loadV1Feed } from "./data";
import type { V1TokenCard } from "./types";

export const STRONG_SMOKE_MINT = "9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC";

type LatestScores = {
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  holder_count: number | null;
};

async function loadHeldAndScores(db: AppDb, mints: string[]) {
  const held = new Set<string>();
  const scores = new Map<string, LatestScores>();
  if (!mints.length) return { held, scores };
  const mintList = sql.join(mints.map((m) => sql`${m}`), sql`, `);
  const [heldRows, scoreRows] = await Promise.all([
    asRows<{ mint: string }>(
      await db.execute(sql`SELECT mint FROM public.tokens WHERE sniper_hold AND mint IN (${mintList})`),
    ),
    asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT DISTINCT ON (mint) mint, safety, momentum, flow, holder_count
        FROM public.token_score_history
        WHERE mint IN (${mintList})
        ORDER BY mint, observed_at DESC
      `),
    ),
  ]);
  for (const r of heldRows) held.add(String(r.mint));
  for (const r of scoreRows) {
    scores.set(String(r.mint), {
      safety: asNumber(r.safety),
      momentum: asNumber(r.momentum),
      flow: asNumber(r.flow),
      holder_count: asNumber(r.holder_count),
    });
  }
  return { held, scores };
}

export async function captureStrongEntries(db: AppDb) {
  const feed = await loadV1Feed(db, { tab: "active", uncapped: true, readOnly: false });
  const strong = feed.items.filter(
    (c) => c.combined.verdict === "STRONG" && c.mint !== STRONG_SMOKE_MINT && c.mcap != null && c.mcap > 0,
  );
  const evaluated = feed.items.length;
  if (!strong.length) return { evaluated, strong: 0, heldSkipped: 0, inserted: 0 };

  const existing = new Set(
    asRows<{ mint: string }>(
      await db.execute(sql`SELECT mint FROM pipzo.strong_entries_v1 WHERE entry_kind = 'first'`),
    ).map((r) => String(r.mint)),
  );
  const fresh = strong.filter((c) => !existing.has(c.mint));
  if (!fresh.length) return { evaluated, strong: strong.length, heldSkipped: 0, inserted: 0 };

  const { held, scores } = await loadHeldAndScores(db, fresh.map((c) => c.mint));
  let inserted = 0;
  let heldSkipped = 0;
  for (const c of fresh) {
    if (held.has(c.mint)) {
      heldSkipped++;
      continue;
    }
    inserted += await insertFirstStrong(db, c, scores.get(c.mint) ?? null);
  }
  return { evaluated, strong: strong.length, heldSkipped, inserted };
}

async function insertFirstStrong(db: AppDb, c: V1TokenCard, s: LatestScores | null): Promise<number> {
  const buyers = (c.selectedBuyers ?? []).map((b) => b.label).filter(Boolean);
  const snapshot = {
    capturedAt: Date.now(),
    card: c,
    latestKeelScores: s,
  };
  const rows = asRows<{ id: number }>(
    await db.execute(sql`
      INSERT INTO pipzo.strong_entries_v1 (
        mint, symbol, entry_kind, strong_at, lock_at, entry_mcap_usd, entry_liq_usd,
        combined_score, headline, true_created_at, true_age_hours, true_age_source, true_age_bucket,
        run_phase, leg_count, ath_mcap_usd, drawdown_from_ath_pct, drawdown_from_swing_high_pct, hours_since_ath,
        keel_confidence, smart_wallet_count, kol_count, keel_safety, keel_momentum, keel_flow,
        volume_1h_usd, holder_count, dev_wallet, dev_total_launches, dev_prior_checked, dev_rugged_or_dead,
        dev_hold_pct, dev_rugged_flag, gmgn_rug_ratio, pushing_wallets, snapshot,
        max_mcap_after_usd, max_multiple_after, hit_1_5x, hit_2x, died, last_mcap_usd
      )
      SELECT
        ${c.mint}, ${c.symbol ?? null}, 'first', now(),
        ${c.lock?.at != null ? new Date(c.lock.at).toISOString() : null}::timestamptz,
        ${c.mcap}, ${c.liqUsd ?? null},
        ${c.combined.score}, ${c.combined.headline},
        ${c.trueAge.trueCreatedAt != null ? new Date(c.trueAge.trueCreatedAt).toISOString() : null}::timestamptz,
        ${c.trueAge.trueAgeHours}, ${c.trueAge.creationSource}, ${c.trueAge.bucket},
        ${c.runState.phase}, ${c.runState.legCount}, ${c.runState.athMcap}, ${c.runState.drawdownFromAthPct},
        ${c.runState.drawdownFromSwingHighPct}, ${c.runState.hoursSinceAth},
        ${c.confidence ?? null}, ${c.smartCount ?? null}, ${c.kolCount ?? null},
        ${s?.safety ?? null}, ${s?.momentum ?? null}, ${s?.flow ?? null},
        ${c.volH1 ?? null}, ${c.holders ?? s?.holder_count ?? null},
        ${c.dev.devWallet}, ${c.dev.totalLaunches}, ${c.dev.priorChecked}, ${c.dev.ruggedOrDead},
        ${c.dev.devHoldPct}, ${c.dev.devRuggedFlag}, ${c.dev.gmgnRugRatio},
        ${buyers.join(" | ") || null}, ${JSON.stringify(snapshot)}::jsonb,
        ${c.mcap}, 1, false, false, false, ${c.mcap}
      WHERE NOT EXISTS (SELECT 1 FROM public.tokens t WHERE t.mint = ${c.mint} AND t.sniper_hold)
      ON CONFLICT (mint) DO NOTHING
      RETURNING id
    `),
  );
  return rows.length;
}

/** Refresh outcome columns for every stored entry from quotes observed after strong_at. */
export async function updateStrongEntryOutcomes(db: AppDb) {
  const rows = asRows<{ id: number }>(
    await db.execute(sql`
      WITH pts AS (
        SELECT e.id, q.observed_at, q.mcap_usd
        FROM pipzo.strong_entries_v1 e
        JOIN pipzo.quotes q ON q.mint = e.mint AND q.observed_at > e.strong_at
        WHERE q.mcap_usd IS NOT NULL AND q.mcap_usd > 0
        UNION ALL
        SELECT e.id, h.observed_at, h.mcap_usd
        FROM pipzo.strong_entries_v1 e
        JOIN public.token_score_history h ON h.mint = e.mint AND h.observed_at > e.strong_at
        WHERE h.mcap_usd IS NOT NULL AND h.mcap_usd > 0
      ),
      agg AS (
        SELECT id, max(mcap_usd) AS max_mc, (array_agg(mcap_usd ORDER BY observed_at DESC))[1] AS last_mc
        FROM pts GROUP BY id
      ),
      pk AS (
        SELECT DISTINCT ON (p.id) p.id, p.observed_at AS max_at
        FROM pts p JOIN agg a ON a.id = p.id AND a.max_mc = p.mcap_usd
        ORDER BY p.id, p.observed_at ASC
      )
      UPDATE pipzo.strong_entries_v1 e SET
        max_mcap_after_usd = GREATEST(COALESCE(e.entry_mcap_usd, 0), COALESCE(a.max_mc, e.entry_mcap_usd, 0)),
        max_multiple_after = CASE WHEN e.entry_mcap_usd > 0
          THEN GREATEST(COALESCE(e.entry_mcap_usd, 0), COALESCE(a.max_mc, e.entry_mcap_usd, 0)) / e.entry_mcap_usd END,
        max_at = CASE WHEN a.max_mc > e.entry_mcap_usd THEN pk.max_at ELSE e.strong_at END,
        hit_1_5x = COALESCE(a.max_mc >= e.entry_mcap_usd * 1.5, false),
        hit_2x = COALESCE(a.max_mc >= e.entry_mcap_usd * 2.0, false),
        last_mcap_usd = COALESCE(a.last_mc, e.entry_mcap_usd),
        died = COALESCE(a.last_mc, e.entry_mcap_usd) < 5000
          OR (COALESCE(a.last_mc, e.entry_mcap_usd) <= e.entry_mcap_usd * 0.3
              AND COALESCE(a.max_mc, 0) < e.entry_mcap_usd * 1.5),
        outcome_updated_at = now()
      FROM agg a LEFT JOIN pk ON pk.id = a.id
      WHERE e.id = a.id
      RETURNING e.id
    `),
  );
  return { updated: rows.length };
}

export type StrongEntryRow = {
  id: number;
  mint: string;
  symbol: string | null;
  strongAt: number | null;
  lockAt: number | null;
  entryMcap: number | null;
  entryLiq: number | null;
  score: number | null;
  headline: string | null;
  trueAgeHours: number | null;
  trueAgeSource: string | null;
  phase: string | null;
  legs: number | null;
  ddAth: number | null;
  ddSwing: number | null;
  hoursSinceAth: number | null;
  confidence: number | null;
  smart: number | null;
  kol: number | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  volume1h: number | null;
  holders: number | null;
  devLaunches: number | null;
  devHoldPct: number | null;
  devRugged: boolean | null;
  pushingWallets: string | null;
  maxMultiple: number | null;
  hit15: boolean | null;
  hit2: boolean | null;
  died: boolean | null;
  lastMcap: number | null;
  hoursToPeak: number | null;
  outcomeUpdatedAt: number | null;
};

/** Public archived scalar read only; never select the private full snapshot or claim verified performance. */
export async function listStrongArchivePage(db: AppDb, requestedLimit = 500, asOf = Date.now()) {
  const limit = Number.isFinite(requestedLimit) ? Math.max(1,Math.min(5000,Math.floor(requestedLimit))) : 500;
  const clock = new Date(asOf).toISOString();
  const rows = asRows<Record<string, unknown>>(
    await db.execute(sql`
      SELECT id,mint,symbol,strong_at,lock_at,entry_mcap_usd,entry_liq_usd,combined_score,headline,
        true_age_hours,true_age_source,run_phase,leg_count,drawdown_from_ath_pct,drawdown_from_swing_high_pct,hours_since_ath,
        keel_confidence,smart_wallet_count,kol_count,keel_safety,keel_momentum,keel_flow,volume_1h_usd,holder_count,
        dev_total_launches,dev_hold_pct,dev_rugged_flag,pushing_wallets,max_multiple_after,hit_1_5x,hit_2x,died,last_mcap_usd,
        outcome_updated_at, extract(epoch from (max_at - strong_at)) / 3600 AS hours_to_peak
      FROM pipzo.strong_entries_v1
      WHERE strong_at <= ${clock}::timestamptz
      ORDER BY strong_at DESC, id DESC
      LIMIT ${limit+1}
    `),
  );
  const ms = (v: unknown) => asDate(v)?.getTime() ?? null;
  const scope = { asOf, limit, capped: rows.length > limit, count: Math.min(rows.length,limit), basis: "historical_legacy_unvalidated" as const };
  const entries: StrongEntryRow[] = rows.slice(0,limit).map((r) => {
    const outcome = ms(r.outcome_updated_at);
    const updated = outcome != null && outcome <= asOf && outcome >= (ms(r.strong_at) ?? Infinity) ? outcome : null;
    return ({
    id: Number(r.id),
    mint: String(r.mint),
    symbol: r.symbol == null ? null : String(r.symbol),
    strongAt: ms(r.strong_at),
    lockAt: ms(r.lock_at),
    entryMcap: asNumber(r.entry_mcap_usd),
    entryLiq: asNumber(r.entry_liq_usd),
    score: asNumber(r.combined_score),
    headline: r.headline == null ? null : String(r.headline),
    trueAgeHours: asNumber(r.true_age_hours),
    trueAgeSource: r.true_age_source == null ? null : String(r.true_age_source),
    phase: r.run_phase == null ? null : String(r.run_phase),
    legs: asNumber(r.leg_count),
    ddAth: asNumber(r.drawdown_from_ath_pct),
    ddSwing: asNumber(r.drawdown_from_swing_high_pct),
    hoursSinceAth: asNumber(r.hours_since_ath),
    confidence: asNumber(r.keel_confidence),
    smart: asNumber(r.smart_wallet_count),
    kol: asNumber(r.kol_count),
    safety: asNumber(r.keel_safety),
    momentum: asNumber(r.keel_momentum),
    flow: asNumber(r.keel_flow),
    volume1h: asNumber(r.volume_1h_usd),
    holders: asNumber(r.holder_count),
    devLaunches: asNumber(r.dev_total_launches),
    devHoldPct: asNumber(r.dev_hold_pct),
    devRugged: r.dev_rugged_flag == null ? null : Boolean(r.dev_rugged_flag),
    pushingWallets: r.pushing_wallets == null ? null : String(r.pushing_wallets),
    maxMultiple: updated == null ? null : asNumber(r.max_multiple_after),
    hit15: updated == null || r.hit_1_5x == null ? null : Boolean(r.hit_1_5x),
    hit2: updated == null || r.hit_2x == null ? null : Boolean(r.hit_2x),
    died: updated == null || r.died == null ? null : Boolean(r.died),
    lastMcap: updated == null ? null : asNumber(r.last_mcap_usd),
    hoursToPeak: updated == null ? null : asNumber(r.hours_to_peak),
    outcomeUpdatedAt: updated,
  });});
  return {entries,scope};
}
