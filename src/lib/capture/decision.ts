/**
 * Record-only decision trail. Rebuilds the Conf80 lock checks from the frozen Keel state at lock time,
 * with each check's actual value and threshold. Mirrors CONF80_LOCK_VETO_SQL + the lock WHERE clause;
 * it never changes gates or scoring.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import {
  BLOWOFF_AGE_MS,
  BLOWOFF_CHANGE_PCT,
  BLOWOFF_VOL_MC,
  INSIDER_VETO,
  insiderVeto,
  LATE_RED_PCT,
  SEVERE_RUG_SCORE,
  TOP10_VETO_PCT,
} from "@/lib/logic/lock-vetoes";
import { CONF80_MIN_MCAP_USD, MAX_MCAP_USD } from "@/lib/market-bands";

export const LOCK_CONFIDENCE_MIN = 80;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

export type DecisionCheck = { key: string; label: string; value: string; threshold: string; pass: boolean; note?: string };
export type LockDecision = {
  kind: "conf80_lock";
  locked_at: string | null;
  summary: string;
  checks: DecisionCheck[];
  confidence: number | null;
  score: number | null;
  score_breakdown: Rec | null;
  confidence_reasons: string[];
  gmgn: { safety: number | null; momentum: number | null; flow: number | null } | null;
  frozen_at: string | null;
  /** $11K minimum entry MC (locks made after the rule). ready_at = first tick it passed everything else. */
  min_mcap?: { entry_mcap_usd: number | null; source: string | null; ready_at: string | null; crossed_at: string | null; ready_mcap_usd: number | null; waited_min: number | null } | null;
};

/** conf80_locks columns that describe the $11K minimum; absent (mcap_source NULL) for locks made before the rule. */
export type LockMeta = { entry_mcap_usd?: unknown; mcap_source?: unknown; ready_at?: unknown; mcap_crossed_at?: unknown; ready_mcap_usd?: unknown };

const usd = (n: number | null) => (n == null ? "—" : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${n.toFixed(0)}`);
const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 10) / 10}%`);

export function buildLockDecision(keelState: unknown, lockedAt: string | null, meta?: LockMeta | null): LockDecision {
  const k = rec(keelState);
  const conf = num(k.confidence);
  const mcap = num(k.mcap_usd);
  const chg = num(k.chg_h1);
  const volH1 = num(k.vol_h1);
  const rug = num(k.rug_score);
  const insiders = num(k.rug_insiders);
  const insiderShare = num(k.insider_supply_pct);
  const holders = num(k.total_holders);
  const top10 = num(k.top10_pct);
  const at = lockedAt ? Date.parse(lockedAt) : k.at ? Date.parse(String(k.at)) : Date.now();
  const born = k.pair_created_at ? Date.parse(String(k.pair_created_at)) : k.first_seen_at ? Date.parse(String(k.first_seen_at)) : NaN;
  const ageMs = Number.isFinite(born) ? at - born : null;
  const volMc = volH1 != null && mcap != null && mcap > 0 ? volH1 / mcap : null;
  const young = ageMs != null && ageMs < BLOWOFF_AGE_MS;
  const blowoff = young && ((chg != null && chg > BLOWOFF_CHANGE_PCT) || (volMc != null && volMc > BLOWOFF_VOL_MC));
  const checks: DecisionCheck[] = [
    { key: "confidence", label: "Confidence", value: conf == null ? "—" : String(conf), threshold: `> ${LOCK_CONFIDENCE_MIN}`, pass: conf != null && conf > LOCK_CONFIDENCE_MIN },
    { key: "mcap_cap", label: "Market cap cap", value: usd(mcap), threshold: `≤ ${usd(MAX_MCAP_USD)} (missing passes)`, pass: mcap == null || mcap <= MAX_MCAP_USD },
    {
      key: "launch_blowoff", label: "Veto: launch blow-off", pass: !blowoff,
      value: `age ${ageMs == null ? "—" : `${Math.round(ageMs / 60_000)}m`}, 1h ${pct(chg)}, vol/MC ${volMc == null ? "—" : volMc.toFixed(2)}`,
      threshold: `blocks if age < ${BLOWOFF_AGE_MS / 60_000}m and (1h > ${BLOWOFF_CHANGE_PCT}% or vol/MC > ${BLOWOFF_VOL_MC})`,
    },
    { key: "late_red_top", label: "Veto: late red top", value: pct(chg), threshold: `blocks if 1h < ${LATE_RED_PCT}%`, pass: !(chg != null && chg < LATE_RED_PCT) },
    { key: "severe_rug", label: "Veto: RugCheck score", value: rug == null ? "—" : String(rug), threshold: `blocks if ≥ ${SEVERE_RUG_SCORE}`, pass: !(rug != null && rug >= SEVERE_RUG_SCORE) },
    {
      key: "insiders", label: "Veto: insider supply share",
      value: insiderShare != null ? `${insiderShare.toFixed(1)}% of supply (${insiders ?? "—"} wallets)` : insiders == null ? "—" : `${insiders} wallets${holders ? ` of ${holders} holders` : ""}`,
      threshold: `blocks if insiders hold ≥ ${INSIDER_VETO}% of supply (no supply data: ≥ half of holders)`,
      pass: !insiderVeto({ graphInsiders: insiders, insiderSupplyPct: insiderShare, totalHolders: holders }),
    },
    { key: "top10", label: "Veto: top-10 holders", value: pct(top10), threshold: `blocks if ≥ ${TOP10_VETO_PCT}%`, pass: !(top10 != null && top10 >= TOP10_VETO_PCT) },
  ];
  for (const c of checks) if (c.value.includes("—") && c.pass && c.key !== "confidence") c.note = "missing data never vetoes (fail open)";
  const iso = (v: unknown) => (v == null || v === "" ? null : new Date(v instanceof Date ? v : String(v)).toISOString());
  let minMcap: LockDecision["min_mcap"] = null;
  if (meta && meta.mcap_source != null) {
    const entry = num(meta.entry_mcap_usd) ?? mcap;
    const readyAt = iso(meta.ready_at);
    const crossedAt = iso(meta.mcap_crossed_at);
    const waited = readyAt && crossedAt ? Math.max(0, Math.round((Date.parse(crossedAt) - Date.parse(readyAt)) / 60_000)) : null;
    minMcap = { entry_mcap_usd: entry, source: String(meta.mcap_source), ready_at: readyAt, crossed_at: crossedAt, ready_mcap_usd: num(meta.ready_mcap_usd), waited_min: waited };
    checks.splice(2, 0, {
      key: "min_mcap", label: "Minimum entry MC", value: usd(entry), threshold: `≥ ${usd(CONF80_MIN_MCAP_USD)} (below = waits, never blocks)`,
      pass: entry != null && entry >= CONF80_MIN_MCAP_USD,
      note: readyAt ? `ready ${readyAt.slice(11, 16)} UTC at ${usd(num(meta.ready_mcap_usd))}, waited ${waited ?? "—"}m for $11k` : undefined,
    });
  }
  const gates = minMcap ? 3 : 2;
  const g = rec(k.gmgn);
  const clear = checks.slice(gates).filter((c) => c.pass).length;
  const mcText = minMcap ? `MC ${usd(minMcap.entry_mcap_usd)} (≥ ${usd(CONF80_MIN_MCAP_USD)}, ≤ ${usd(MAX_MCAP_USD)})` : `MC ${usd(mcap)} ≤ ${usd(MAX_MCAP_USD)}`;
  const summary = `Confidence ${conf ?? "—"} > ${LOCK_CONFIDENCE_MIN} · ${mcText} · ${clear}/${checks.length - gates} vetoes clear`;
  return {
    kind: "conf80_lock",
    locked_at: lockedAt,
    summary,
    checks,
    confidence: conf,
    score: num(k.score),
    score_breakdown: Object.keys(rec(k.score_breakdown)).length ? rec(k.score_breakdown) : null,
    confidence_reasons: Array.isArray(k.confidence_reasons) ? (k.confidence_reasons as unknown[]).map(String) : [],
    gmgn: Object.keys(g).length ? { safety: num(g.safety), momentum: num(g.momentum), flow: num(g.flow) } : null,
    frozen_at: k.at ? String(k.at) : null,
    min_mcap: minMcap,
  };
}

/** Stamp decision records on lock snapshots that don't have one yet (cheap; runs each capture tick). */
export async function stampLockDecisions(db: AppDb): Promise<number> {
  const rows = asRows<{ id: unknown; keel_state: unknown; locked_at: unknown; entry_mcap_usd: unknown; mcap_source: unknown; ready_at: unknown; mcap_crossed_at: unknown; ready_mcap_usd: unknown }>(await db.execute(sql`
    SELECT s.id, s.keel_state, c.locked_at, c.entry_mcap_usd, c.mcap_source, c.ready_at, c.mcap_crossed_at, r.ready_mcap_usd
    FROM capture_snapshots s LEFT JOIN conf80_locks c ON c.mint = s.mint LEFT JOIN conf80_ready r ON r.mint = s.mint
    WHERE s.kind = 'lock' AND s.decision IS NULL AND s.keel_state IS NOT NULL ORDER BY s.id DESC LIMIT 50`));
  for (const r of rows) {
    const ks = typeof r.keel_state === "string" ? JSON.parse(r.keel_state) : r.keel_state;
    const lockedAt = r.locked_at ? new Date(String(r.locked_at)).toISOString() : null;
    await db.execute(sql`UPDATE capture_snapshots SET decision = ${JSON.stringify(buildLockDecision(ks, lockedAt, r))}::jsonb WHERE id = ${Number(r.id)}`);
  }
  return rows.length;
}

export { A_PLUS_RULES } from "@/lib/capture/decision-rules";
