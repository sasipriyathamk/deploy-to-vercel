import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { publishReading } from "@/lib/logic/confidence";
import { scoreToken } from "@/lib/logic/score";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import {
  applyHistory,
  applyObservation,
  emptyLifeState,
  toPublic,
  type LifeCursor,
  type LifeObs,
  type LifePublic,
  type LifeState,
  sortMilestones,
  type Milestone,
} from "@/lib/logic/lifecycle";

type MemoryBlob = {
  milestones?: Milestone[];
  cursor?: LifeCursor;
  ageHours?: number | null;
  sniperBuySol?: number | null;
  recentVolM5?: number[];
  lockEntryMcap?: number | null;
  currentMcap?: number | null;
  postLockPeakMc?: number | null;
};

function num(v: unknown): number | null {
  return asNumber(v);
}

function asBool(v: unknown): boolean | null {
  if (v == null) return null;
  if (typeof v === "boolean") return v;
  if (v === "t" || v === "true") return true;
  if (v === "f" || v === "false") return false;
  return null;
}

/** GMGN's creation time when present, else DexScreener's pair_created_at (so a token GMGN has not seen still gets an age). */
export function createdAtOf(gmgn: unknown, pairCreatedAt?: unknown): Date | null {
  const raw = gmgn && typeof gmgn === "object" ? (gmgn as { createdAt?: unknown }).createdAt : null;
  const n = typeof raw === "number" ? raw : raw != null ? Number(raw) : NaN;
  if (Number.isFinite(n) && n > 0) {
    const d = new Date(n > 1e12 ? n : n * 1000);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const pair = asDate(pairCreatedAt);
  return pair && pair.getTime() > 0 ? pair : null;
}

function parseState(row: Record<string, unknown> | null): LifeState | null {
  if (!row) return null;
  const mem = (asJson(row.memory) ?? {}) as MemoryBlob;
  const s = emptyLifeState();
  return {
    ...s,
    archetype: (row.archetype as LifeState["archetype"]) ?? s.archetype,
    lifecycleStage: (row.stage as LifeState["lifecycleStage"]) ?? s.lifecycleStage,
    waveCount: num(row.wave_count) ?? 0,
    dipRecoveries: num(row.dip_recoveries) ?? 0,
    maxDrawdownSurvivedPct: num(row.max_drawdown_survived_pct),
    peakMc: num(row.peak_mc_usd),
    peakAt: asDate(row.peak_at)?.toISOString() ?? null,
    timeToPeakMinutes: num(row.time_to_peak_minutes),
    drawdownFromPeakPct: num(row.drawdown_from_peak_pct),
    endedAt: asDate(row.ended_at)?.toISOString() ?? null,
    volWakeupX: num(row.vol_wakeup_x),
    volWakeup: (num(row.vol_wakeup_x) ?? 0) >= 5,
    walletConviction: (row.wallet_conviction as LifeState["walletConviction"]) ?? "unknown",
    walletHold: (row.wallet_hold as LifeState["walletHold"]) ?? "unknown",
    flow: (row.flow as LifeState["flow"]) ?? "unknown",
    thesis: typeof row.thesis === "string" ? row.thesis : "",
    ageHours: num(mem.ageHours) ?? s.ageHours,
    sniperBuySol: num(mem.sniperBuySol) ?? s.sniperBuySol,
    milestones: Array.isArray(mem.milestones) ? sortMilestones(mem.milestones) : [],
    cursor: {
      ...s.cursor,
      ...(mem.cursor ?? {}),
      dipFloorMcap: mem.cursor && "dipFloorMcap" in mem.cursor ? mem.cursor.dipFloorMcap ?? null : s.cursor.dipFloorMcap,
    },
    recentVolM5: Array.isArray(mem.recentVolM5)
      ? mem.recentVolM5.filter((n): n is number => typeof n === "number" && Number.isFinite(n)).slice(-4)
      : [],
    lockEntryMcap: num(mem.lockEntryMcap),
    currentMcap: num(mem.currentMcap),
    postLockPeakMc: num(mem.postLockPeakMc),
  };
}

function obsFromRow(row: Record<string, unknown>, now: Date): LifeObs {
  return {
    now,
    createdAt: createdAtOf(row.gmgn, row.pair_created_at),
    firstSeenAt: asDate(row.first_seen_at),
    lockedAt: asDate(row.locked_at),
    lockEntryMcap: num(row.lock_entry_mcap),
    lockEntryConf: num(row.lock_entry_conf),
    confidence: num(row.confidence),
    mcapUsd: num(row.last_mcap_usd),
    peakMcapUsd: num(row.ath_mcap_usd),
    peakAt: asDate(row.ath_at),
    volH1: num(row.last_vol_h1),
    volH24: num(row.last_vol_h24) ?? num(row.snap_vol_h24),
    volM5: num(row.last_vol_m5),
    buysM5: num(row.last_buys_m5),
    sellsM5: num(row.last_sells_m5),
    buysH1: num(row.last_buys_h1),
    sellsH1: num(row.last_sells_h1),
    sniperBuySol: num(row.sniper_buy_sol),
    sniperStillHolding: asBool(row.sniper_still_holding),
    latestWalletBuyAt: asDate(row.latest_wallet_buy_at),
    firstSeenMcap: num(row.first_seen_mcap_usd),
    lockPeakMcap: num(row.lock_peak_mcap),
    lockPeakAt: asDate(row.lock_peak_at),
  };
}

/**
 * The lock's stored after-entry peak (stamped from candles by the live step) is a past, printed price, so it is replayed
 * at its own time. Without it the sampled history misses intrabar peaks and 2x/new-peak milestones land late or out of order.
 */
export function withLockPeak(obs: LifeObs[], lockPeakMcap: number | null, lockPeakAt: Date | null, now: Date): LifeObs[] {
  if (!obs.length || lockPeakMcap == null || !(lockPeakMcap > 0) || !lockPeakAt || lockPeakAt.getTime() > now.getTime()) return obs;
  const t = lockPeakAt.getTime();
  if (obs.some((o) => o.now.getTime() === t && o.mcapUsd === lockPeakMcap)) return obs;
  const idx = obs.findIndex((o) => o.now.getTime() > t);
  const prev = idx === -1 ? obs[obs.length - 1]! : idx > 0 ? obs[idx - 1]! : null;
  const row: LifeObs = { ...(prev ?? obs[0]!), now: lockPeakAt, mcapUsd: lockPeakMcap, confidence: prev?.confidence ?? null };
  return idx === -1 ? [...obs, row] : [...obs.slice(0, idx), row, ...obs.slice(idx)];
}

/** Frozen legacy score-context replay; full display/evidence replay is wave-evidence.ts.
 * Do not feed the new research lifecycle into score or lock eligibility without validation. */
async function historyObs(db: AppDb, mint: string, base: LifeObs): Promise<LifeObs[]> {
  const rows = asRows<{ observed_at: unknown; confidence: unknown; mcap_usd: unknown }>(
    await db.execute(sql`SELECT observed_at, confidence, mcap_usd
      FROM token_score_history WHERE mint = ${mint} AND (confidence IS NOT NULL OR mcap_usd IS NOT NULL)
      ORDER BY observed_at ASC LIMIT 400`),
  );
  if (rows.length === 0) return [];
  return rows.map((r) => ({
    ...base,
    now: asDate(r.observed_at) ?? base.now,
    confidence: num(r.confidence),
    mcapUsd: num(r.mcap_usd),
    // Running peak only — never leak the token's final/future ATH into earlier ticks.
    peakMcapUsd: null,
    peakAt: null,
    // Wallet-buy re-awaken applies only on the live tick, not during historical replay.
    latestWalletBuyAt: null,
    // The lock's stored peak is "now"; replaying it into earlier ticks would leak a future peak.
    lockPeakMcap: null,
    lockPeakAt: null,
  }));
}

async function loadRow(db: AppDb, mint: string): Promise<Record<string, unknown> | null> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT
      t.mint,t.xmin::text AS token_revision,t.symbol, t.confidence, t.first_seen_at, t.first_seen_mcap_usd, t.last_mcap_usd, t.ath_mcap_usd, t.ath_at,
      t.last_vol_h1, t.last_vol_h24, t.last_vol_m5, t.last_buys_m5, t.last_sells_m5,
      t.last_buys_h1, t.last_sells_h1, t.sniper_buy_sol, CASE WHEN t.sniper_holding_observed_at BETWEEN now()-interval '24 hours' AND now() THEN t.sniper_still_holding END AS sniper_still_holding, t.gmgn, t.pair_created_at,
      t.last_liq_usd, t.last_price_usd, t.ath_price_usd, t.entry_at, t.entry_mcap_usd,
      t.first_alert_mcap_usd, t.venue, t.graduated, t.top_holder_pct, t.mint_revoked,
      t.freeze_revoked, t.rugcheck_normalised, t.score, t.score_pending, t.score_breakdown,
      c.locked_at, c.entry_mcap_usd AS lock_entry_mcap, c.entry_confidence AS lock_entry_conf,
      c.peak_mcap_usd AS lock_peak_mcap, c.peak_at AS lock_peak_at,
      (SELECT MAX(e.block_time) FROM raw_events e
        WHERE e.mint = t.mint AND e.side = 'buy' AND e.err = false) AS latest_wallet_buy_at,
      (SELECT (x.payload->'snap'->>'volH24')::double precision
         FROM token_checks x WHERE x.mint = t.mint AND x.payload->'snap'->>'volH24' IS NOT NULL
         ORDER BY x.checked_at DESC LIMIT 1) AS snap_vol_h24
    FROM tokens t
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE t.mint = ${mint}`));
  return rows[0] ?? null;
}

async function save(db: AppDb, mint: string, state: LifeState): Promise<void> {
  const memory = {
    milestones: state.milestones, cursor: state.cursor, ageHours: state.ageHours, sniperBuySol: state.sniperBuySol,
    recentVolM5: state.recentVolM5 ?? [], lockEntryMcap: state.lockEntryMcap ?? null, currentMcap: state.currentMcap ?? null,
    postLockPeakMc: state.postLockPeakMc ?? null,
  };
  await db.execute(sql`INSERT INTO token_lifecycle (
      mint, archetype, stage, wave_count, dip_recoveries, max_drawdown_survived_pct,
      peak_mc_usd, peak_at, time_to_peak_minutes, drawdown_from_peak_pct, ended_at,
      vol_wakeup_x, wallet_conviction, wallet_hold, flow, thesis, memory, updated_at
    ) VALUES (
      ${mint}, ${state.archetype}, ${state.lifecycleStage}, ${state.waveCount}, ${state.dipRecoveries},
      ${state.maxDrawdownSurvivedPct}, ${state.peakMc}, ${state.peakAt}, ${state.timeToPeakMinutes},
      ${state.drawdownFromPeakPct}, ${state.endedAt}, ${state.volWakeupX}, ${state.walletConviction},
      ${state.walletHold}, ${state.flow}, ${state.thesis}, ${JSON.stringify(memory)}::jsonb, now()
    )
    ON CONFLICT (mint) DO UPDATE SET
      archetype = EXCLUDED.archetype, stage = EXCLUDED.stage, wave_count = EXCLUDED.wave_count,
      dip_recoveries = EXCLUDED.dip_recoveries, max_drawdown_survived_pct = EXCLUDED.max_drawdown_survived_pct,
      peak_mc_usd = EXCLUDED.peak_mc_usd, peak_at = EXCLUDED.peak_at, time_to_peak_minutes = EXCLUDED.time_to_peak_minutes,
      drawdown_from_peak_pct = EXCLUDED.drawdown_from_peak_pct, ended_at = EXCLUDED.ended_at,
      vol_wakeup_x = EXCLUDED.vol_wakeup_x, wallet_conviction = EXCLUDED.wallet_conviction,
      wallet_hold = EXCLUDED.wallet_hold, flow = EXCLUDED.flow, thesis = EXCLUDED.thesis,
      memory = EXCLUDED.memory || CASE WHEN token_lifecycle.memory ? 'wave_v2' THEN jsonb_build_object('wave_v2',token_lifecycle.memory->'wave_v2') ELSE '{}'::jsonb END, updated_at = now()`);
}

export async function syncTokenLifecycle(db: AppDb, mint: string, opts: { rescore?: boolean } = {}): Promise<LifePublic | null> {
  const row = await loadRow(db, mint);
  if (!row) return null;
  const now = new Date();
  const current = obsFromRow(row, now);
  // Always rebuild from history so dip/recovery milestones cannot keep a future-peak leak.
  const hist = withLockPeak(await historyObs(db, mint, current), current.lockPeakMcap ?? null, current.lockPeakAt ?? null, now);
  let state = hist.length ? applyHistory(hist) : emptyLifeState();
  state = applyObservation(state, current);
  await save(db, mint, state);
  rememberScoreContext(mint, {
    recentVolM5: state.recentVolM5 ?? [],
    lifecycleStage: state.lifecycleStage,
    locked: asDate(row.locked_at) != null,
  });
  if (opts.rescore !== false) try { await maybeRescoreFromLifecycle(db, mint, row, state); } catch (error) {
    console.warn("[keel] lifecycle rescore", mint, error instanceof Error ? error.message : "failed");
  }
  return toPublic(state);
}

function asBoolish(v: unknown): boolean {
  return v === true || v === "t" || v === "true";
}

/** Refresh the live score from already-stored market fields + lifecycle. Never touches conf80_locks.entry_confidence. */
async function maybeRescoreFromLifecycle(db: AppDb, mint: string, row: Record<string, unknown>, state: LifeState): Promise<void> {
  const score = scoreToken({
    liqUsd: num(row.last_liq_usd),
    volM5: num(row.last_vol_m5),
    volH1: num(row.last_vol_h1),
    volH24: num(row.last_vol_h24) ?? num(row.snap_vol_h24),
    buysM5: num(row.last_buys_m5),
    sellsM5: num(row.last_sells_m5),
    buysH1: num(row.last_buys_h1),
    sellsH1: num(row.last_sells_h1),
    topHolderPct: num(row.top_holder_pct),
    mintRevoked: row.mint_revoked == null ? null : asBoolish(row.mint_revoked),
    freezeRevoked: row.freeze_revoked == null ? null : asBoolish(row.freeze_revoked),
    rugcheckNormalised: num(row.rugcheck_normalised),
    entryAt: asDate(row.entry_at),
    now: new Date(),
    venue: typeof row.venue === "string" ? row.venue : null,
    graduated: asBoolish(row.graduated),
    lastPriceUsd: num(row.last_price_usd),
    athPriceUsd: num(row.ath_price_usd),
    mcUsd: num(row.last_mcap_usd),
    entryMcUsd: num(row.lock_entry_mcap) ?? num(row.entry_mcap_usd) ?? num(row.first_alert_mcap_usd),
    recentVolM5: state.recentVolM5,
    locked: asDate(row.locked_at) != null,
    lifecycleStage: state.lifecycleStage,
  });
  const established = row.score_breakdown != null;
  const published = publishReading({
    established,
    current: num(row.score) ?? score.total,
    pending: num(row.score_pending),
    next: score.total,
  });
  // A pending jump must not replace the factors of the published score.
  await db.execute(sql`UPDATE tokens SET
      score = ${published.value},
      score_pending = ${published.pending},
      score_breakdown = CASE WHEN ${published.pending}::integer IS NULL
        THEN ${JSON.stringify(score)}::jsonb ELSE score_breakdown END
    WHERE mint = ${mint} AND xmin::text=${typeof row.token_revision==="string"?row.token_revision:null} AND score IS NOT DISTINCT FROM ${num(row.score)}::integer
      AND score_pending IS NOT DISTINCT FROM ${num(row.score_pending)}::integer`);
}

/** Lock catch-up batch per lifecycle sync. Each item is ~3 cheap queries (no rescore). */
export const LAGGING_LOCK_BATCH = 40;

/**
 * Locks to resync outside the 200 most recently checked, in priority order:
 *  0. collapsed (market cap under $5k, or 85%+ off the lock's peak and also below the lock entry) but not stored as dead, not touched in the last 10 minutes
 *  1. a stored dead mark from before the lock (it must be dropped and any post-lock death recorded)
 *  2. everything else lagging (missing row, no lock milestone, or not updated for 30 minutes), oldest first
 * Read-only SELECT; the rewrite itself goes through syncTokenLifecycle.
 */
export const LAGGING_LOCKS_SQL = `
  SELECT c.mint FROM conf80_locks c
  JOIN tokens t ON t.mint = c.mint
  LEFT JOIN token_lifecycle l ON l.mint = c.mint
  CROSS JOIN LATERAL (SELECT
    (t.last_mcap_usd IS NOT NULL AND (
       t.last_mcap_usd < 5000
       OR (t.last_mcap_usd < COALESCE(c.entry_mcap_usd, 0)
           AND t.last_mcap_usd <= 0.15 * GREATEST(COALESCE(c.peak_mcap_usd, 0), COALESCE(c.entry_mcap_usd, 0)))
     )) AS collapsed,
    (l.mint IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(COALESCE(l.memory->'milestones', '[]'::jsonb)) m
       WHERE m->>'kind' = 'dead' AND (m->>'at')::timestamptz < c.locked_at - interval '1 second'
     )) AS pre_lock_dead) f
  WHERE l.mint IS NULL
    OR NOT (COALESCE(l.memory->'milestones', '[]'::jsonb) @> '[{"kind":"conf80_lock"}]'::jsonb)
    OR l.updated_at < now() - interval '30 minutes'
    OR (f.collapsed AND l.stage IS DISTINCT FROM 'dead' AND l.updated_at < now() - interval '10 minutes')
    OR f.pre_lock_dead
  ORDER BY
    CASE WHEN l.mint IS NULL THEN 0
         WHEN f.collapsed AND l.stage IS DISTINCT FROM 'dead' THEN 0
         WHEN f.pre_lock_dead THEN 1 ELSE 2 END,
    l.updated_at ASC NULLS FIRST
  LIMIT ${LAGGING_LOCK_BATCH}`;

export async function syncLifecycles(db: AppDb, limit = 200, deadline = Infinity): Promise<{ synced: number;requested:number;attempted:number;failed:number;deferred:number;note?:string }> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    SELECT t.mint FROM tokens t
    WHERE t.confidence IS NOT NULL OR EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)
    ORDER BY (SELECT l.updated_at FROM token_lifecycle l WHERE l.mint=t.mint) ASC NULLS FIRST,t.last_checked_at DESC NULLS LAST
    LIMIT ${limit}`));
  let synced = 0, attempted=0, failed=0,requested=rows.length;
  let partial=false;
  for (const row of rows) {
    if (Date.now() + 2_000 >= deadline) {partial=true;break;}
    attempted+=1;
    try {
      await syncTokenLifecycle(db, row.mint);
      synced += 1;
    } catch (error) {
      failed+=1;
      console.warn("[keel] lifecycle sync failed", row.mint, error instanceof Error ? error.message : "failed");
    }
  }
  // Locks whose lifecycle is missing, has no conf80_lock milestone, or went stale (they fell out of the 200 most recently
  // checked) are resynced here so a dead lock never sits in "cooling" and every lock gets its lock milestone.
  // Collapsed locks that are not yet stored as dead go first, then locks still carrying a pre-lock dead mark, then oldest first.
  if (Date.now() + 2_000 < deadline) try {
    const lagging = asRows<{ mint: string }>(await db.execute(sql.raw(LAGGING_LOCKS_SQL)));
    requested+=lagging.length;
    for (const row of lagging) {
      if (Date.now() + 2_000 >= deadline) {partial=true;break;}
      attempted+=1;
      try { await syncTokenLifecycle(db, row.mint, { rescore: false }); synced += 1; } catch { failed+=1; }
    }
  } catch (error) {
    partial=true;
    console.warn("[keel] lifecycle lagging-lock pass", error instanceof Error ? error.message : "failed");
  }
  if(Date.now()+2_000>=deadline)partial=true;
  // Tokens outside the 200 most recently checked never get re-synced, so an 'unknown' age stays stuck even when DexScreener
  // has the pair creation time. Resolve those here, archetype only: no rescore, so scores are not touched by this pass.
  if (Date.now() + 2_000 < deadline) try {
    const stuck = asRows<{ mint: string }>(await db.execute(sql`
      SELECT l.mint FROM token_lifecycle l JOIN tokens t ON t.mint = l.mint
      WHERE l.archetype = 'unknown' AND t.pair_created_at IS NOT NULL
      LIMIT 100`));
    requested+=stuck.length;
    for (const row of stuck) {
      if (Date.now() + 2_000 >= deadline) {partial=true;break;}
      attempted+=1;
      try { await syncTokenLifecycle(db, row.mint, { rescore: false }); synced += 1; } catch { failed+=1; }
    }
  } catch (error) {
    partial=true;
    console.warn("[keel] lifecycle unknown-age pass", error instanceof Error ? error.message : "failed");
  }
  return { synced,requested,attempted,failed,deferred:requested-attempted,...(partial?{note:"partial; lifecycle passes remain due"}:{}) };
}

export async function loadLifecycleMap(db: AppDb, mints: string[]): Promise<Map<string, LifePublic>> {
  const map = new Map<string, LifePublic>();
  if (mints.length === 0) return map;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT * FROM token_lifecycle WHERE mint IN (${sql.join(mints.map((m) => sql`${m}`), sql`, `)})`));
  for (const row of rows) {
    const state = parseState(row);
    if (state && row.mint) map.set(String(row.mint), toPublic(state));
  }
  return map;
}

export async function loadLifecycle(db: AppDb, mint: string): Promise<LifePublic | null> {
  const existing = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM token_lifecycle WHERE mint = ${mint}`))[0] ?? null;
  const state = parseState(existing);
  return state ? toPublic(state) : null;
}


export type ScoreLifeContext = {
  recentVolM5: number[];
  lifecycleStage: string | null;
  locked: boolean;
};

const scoreCtx = new Map<string, ScoreLifeContext>();

function rememberScoreContext(mint: string, ctx: ScoreLifeContext): void {
  scoreCtx.set(mint, ctx);
}

export function scoreLifeContext(mint: string): ScoreLifeContext | null {
  return scoreCtx.get(mint) ?? null;
}

/** Load last known lifecycle context so live scoring can apply post-entry + dead caps. */
export async function loadScoreContexts(db: AppDb): Promise<number> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT l.mint, l.stage, l.memory->'recentVolM5' AS recent_vol, c.mint IS NOT NULL AS locked
    FROM token_lifecycle l
    LEFT JOIN conf80_locks c ON c.mint = l.mint`));
  scoreCtx.clear();
  for (const row of rows) {
    const vol = asJson(row.recent_vol);
    const recent = Array.isArray(vol)
      ? vol.filter((n): n is number => typeof n === "number" && Number.isFinite(n)).slice(-4)
      : [];
    const mint = String(row.mint ?? "");
    if (!mint) continue;
    rememberScoreContext(mint, {
      recentVolM5: recent,
      lifecycleStage: typeof row.stage === "string" ? row.stage : null,
      locked: row.locked === true || row.locked === "t" || row.locked === "true",
    });
  }
  return scoreCtx.size;
}
