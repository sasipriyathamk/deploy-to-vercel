import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";

/**
 * One row per Conf80 lock, from data Keel already stores (no provider calls):
 * conf80_locks (entry/current/peak), the lock capture snapshot (fields + decision record),
 * a_plus_evals, tokens.gmgn and Keel's smart_wallets list.
 *
 * Smart money = GMGN smart_degen_count (the "SM n" tag on the board): the lock snapshot's
 * captured value, else the GMGN value frozen in the lock snapshot's Keel state, else the
 * token's current GMGN value (flagged smSource = "now").
 * keelSmart = how many of Keel's own smart_wallets list have this mint in their seen tokens.
 */
export type LockTableRow = {
  mint: string;
  symbol: string | null;
  lockedAt: string;
  lockMcap: number | null;
  curMcap: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  peakAt: string | null;
  smart: number | null;
  smSource: "lock" | "now" | null;
  smartNow: number | null;
  keelSmart: number;
  aPlus: boolean;
  aPlusAt: string | null;
  lockConfidence: number | null;
  curConfidence: number | null;
  top10: number | null;
  insiders: number | null;
  rugScore: number | null;
  lpLocked: number | null;
  liq: number | null;
  chgH1: number | null;
  readyAt: string | null;
  crossedAt: string | null;
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export async function loadLockTable(db: AppDb): Promise<LockTableRow[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.mint, COALESCE(c.symbol, t.symbol) AS symbol, c.locked_at, c.entry_mcap_usd, c.cur_mcap_usd, c.gain_pct,
      c.peak_gain_pct, c.peak_at, c.entry_confidence, c.cur_confidence, c.entry_liq_usd, c.ready_at, c.mcap_crossed_at,
      t.gmgn->>'smartDegen' AS sm_now,
      s.fields->'smart_count'->>'v' AS sm_snap, s.keel_state->'gmgn'->>'smartDegen' AS sm_frozen,
      s.fields->'lp_locked_pct'->>'v' AS lp, s.fields->'liq_usd'->>'v' AS liq_snap,
      s.keel_state->>'top10_pct' AS top10, s.keel_state->>'rug_insiders' AS insiders, s.keel_state->>'rug_score' AS rug,
      s.keel_state->>'chg_h1' AS chg_h1,
      a.first_qualified_at,
      (SELECT count(*) FROM smart_wallets w WHERE c.mint = ANY(w.seen_mints)) AS keel_smart
    FROM conf80_locks c
    LEFT JOIN tokens t ON t.mint = c.mint
    LEFT JOIN LATERAL (SELECT fields, keel_state FROM capture_snapshots x WHERE x.mint = c.mint AND x.kind = 'lock' ORDER BY x.id LIMIT 1) s ON true
    LEFT JOIN a_plus_evals a ON a.mint = c.mint
    ORDER BY c.locked_at DESC`));
  return rows.map((r) => {
    const snap = num(r.sm_snap) ?? num(r.sm_frozen);
    const now = num(r.sm_now);
    return {
      mint: String(r.mint),
      symbol: (r.symbol as string | null) ?? null,
      lockedAt: iso(r.locked_at)!,
      lockMcap: num(r.entry_mcap_usd),
      curMcap: num(r.cur_mcap_usd),
      gainPct: num(r.gain_pct),
      peakGainPct: num(r.peak_gain_pct),
      peakAt: iso(r.peak_at),
      smart: snap ?? now,
      smSource: snap != null ? "lock" : now != null ? "now" : null,
      smartNow: now,
      keelSmart: Number(r.keel_smart) || 0,
      aPlus: r.first_qualified_at != null,
      aPlusAt: iso(r.first_qualified_at),
      lockConfidence: num(r.entry_confidence),
      curConfidence: num(r.cur_confidence),
      top10: num(r.top10),
      insiders: num(r.insiders),
      rugScore: num(r.rug),
      lpLocked: num(r.lp),
      liq: num(r.liq_snap) ?? num(r.entry_liq_usd),
      chgH1: num(r.chg_h1),
      readyAt: iso(r.ready_at),
      crossedAt: iso(r.mcap_crossed_at),
    };
  });
}

export type BucketStat = { label: string; n: number; medianPeak: number | null; avgPeak: number | null; medianNow: number | null };

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function bucketStats(rows: LockTableRow[], edges: { label: string; min: number; max: number }[]): BucketStat[] {
  return edges.map((b) => {
    const inB = rows.filter((r) => r.smart != null && r.smart >= b.min && r.smart <= b.max);
    const peaks = inB.map((r) => r.peakGainPct).filter((x): x is number => x != null);
    const nows = inB.map((r) => r.gainPct).filter((x): x is number => x != null);
    return {
      label: b.label,
      n: inB.length,
      medianPeak: median(peaks),
      avgPeak: peaks.length ? peaks.reduce((a, c) => a + c, 0) / peaks.length : null,
      medianNow: median(nows),
    };
  });
}

/** The buckets asked for (0 / 1–2 / 3–5 / 6+) and a wider set that fits GMGN's scale (counts run into the hundreds). */
export const SM_BUCKETS_ASKED = [
  { label: "0", min: 0, max: 0 }, { label: "1–2", min: 1, max: 2 }, { label: "3–5", min: 3, max: 5 }, { label: "6+", min: 6, max: Infinity },
];
export const SM_BUCKETS_WIDE = [
  { label: "0–24", min: 0, max: 24 }, { label: "25–74", min: 25, max: 74 }, { label: "75–149", min: 75, max: 149 }, { label: "150+", min: 150, max: Infinity },
];
