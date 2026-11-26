import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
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

type MemoryBlob = { milestones?: Milestone[]; cursor?: LifeCursor; ageHours?: number | null; sniperBuySol?: number | null };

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

function createdAtOf(gmgn: unknown): Date | null {
  if (!gmgn || typeof gmgn !== "object") return null;
  const raw = (gmgn as { createdAt?: unknown }).createdAt;
  const n = typeof raw === "number" ? raw : raw != null ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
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
    cursor: mem.cursor ?? s.cursor,
  };
}

function obsFromRow(row: Record<string, unknown>, now: Date): LifeObs {
  return {
    now,
    createdAt: createdAtOf(row.gmgn),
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
  };
}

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
    confidence: num(r.confidence) ?? base.confidence,
    mcapUsd: num(r.mcap_usd) ?? base.mcapUsd,
  }));
}

async function loadRow(db: AppDb, mint: string): Promise<Record<string, unknown> | null> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`SELECT
      t.mint, t.symbol, t.confidence, t.first_seen_at, t.last_mcap_usd, t.ath_mcap_usd, t.ath_at,
      t.last_vol_h1, t.last_vol_h24, t.last_vol_m5, t.last_buys_m5, t.last_sells_m5,
      t.last_buys_h1, t.last_sells_h1, t.sniper_buy_sol, t.sniper_still_holding, t.gmgn,
      c.locked_at, c.entry_mcap_usd AS lock_entry_mcap, c.entry_confidence AS lock_entry_conf,
      (SELECT (x.payload->'snap'->>'volH24')::double precision
         FROM token_checks x WHERE x.mint = t.mint AND x.payload->'snap'->>'volH24' IS NOT NULL
         ORDER BY x.checked_at DESC LIMIT 1) AS snap_vol_h24
    FROM tokens t
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE t.mint = ${mint}`));
  return rows[0] ?? null;
}

async function save(db: AppDb, mint: string, state: LifeState): Promise<void> {
  const memory = { milestones: state.milestones, cursor: state.cursor, ageHours: state.ageHours, sniperBuySol: state.sniperBuySol };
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
      memory = EXCLUDED.memory, updated_at = now()`);
}

export async function syncTokenLifecycle(db: AppDb, mint: string): Promise<LifePublic | null> {
  const row = await loadRow(db, mint);
  if (!row) return null;
  const now = new Date();
  const current = obsFromRow(row, now);
  const existing = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM token_lifecycle WHERE mint = ${mint}`))[0] ?? null;
  let state = parseState(existing);
  if (!state || state.milestones.length === 0) {
    const hist = await historyObs(db, mint, current);
    state = hist.length ? applyHistory(hist) : emptyLifeState();
  }
  state = applyObservation(state, current);
  await save(db, mint, state);
  return toPublic(state);
}

export async function syncLifecycles(db: AppDb, limit = 200): Promise<{ synced: number }> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    SELECT t.mint FROM tokens t
    WHERE t.confidence IS NOT NULL OR EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)
    ORDER BY t.last_checked_at DESC NULLS LAST
    LIMIT ${limit}`));
  let synced = 0;
  for (const row of rows) {
    try {
      await syncTokenLifecycle(db, row.mint);
      synced += 1;
    } catch (error) {
      console.warn("[keel] lifecycle sync failed", row.mint, error instanceof Error ? error.message : "failed");
    }
  }
  return { synced };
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
