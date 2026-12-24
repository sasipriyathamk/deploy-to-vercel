/**
 * Pipzo V0.1 auto AI verdicts (30% move trigger).
 *
 * A V0.1 token (bought by an enabled pipzo.selected_wallets wallet) qualifies when:
 * - its current MC moved >= 30% up or down versus the MC at its last stored verdict, or
 *   versus lock MC (or first-seen MC if not locked) when it has no verdict yet;
 * - current MC >= $5K (Keel dead line) and the quote is fresh (<= 2h);
 * - no verdict attempt for this token in the last 30 minutes.
 * Idle tokens never trigger. Auto runs share the 40/day cap with manual refreshes and
 * make at most PIPZO_V01_AI_AUTO_MAX_PER_RUN (default 4, <= 5 req/min) calls per run.
 * Writes only pipzo.* and ai_usage_log (via logAiUsage). Reads public.* read-only.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { generateV01AiVerdict, getV01AiCostEstimate, isV01AiVerdictEnabled, PIPZO_V01_AI_FEATURE } from "./ai-verdict";

export const AUTO_MOVE_PCT = 0.30;
export const AUTO_MIN_INTERVAL_MIN = 30;
export const AUTO_FRESH_MS = 2 * 3_600_000;
export const AUTO_MIN_MCAP = 5000;

export type AutoCandidate = {
  mint: string;
  symbol: string | null;
  curMc: number;
  curAt: number | null;
  baseMc: number;
  baseKind: "last_verdict" | "lock" | "first_seen";
  movePct: number;
};

const CANDIDATE_SQL = sql`
WITH sel AS (SELECT address FROM pipzo.selected_wallets WHERE enabled = true),
matched AS (
  SELECT t.mint FROM public.tokens t WHERE t.sniper_wallet IN (SELECT address FROM sel)
  UNION
  SELECT r.mint FROM public.raw_events r
  WHERE r.side = 'buy' AND COALESCE(r.err, false) = false AND r.mint IS NOT NULL AND r.wallet IN (SELECT address FROM sel)
)
SELECT m.mint, t.symbol, q.mc AS cur_mc, q.at AS cur_at,
  lv.created_at AS last_verdict_at, lv.mcap_at_verdict AS last_verdict_mc,
  c.locked_at, c.entry_mcap_usd AS lock_mc, t.first_seen_mcap_usd
FROM matched m
JOIN public.tokens t ON t.mint = m.mint
LEFT JOIN public.conf80_locks c ON c.mint = m.mint
LEFT JOIN public.intel_live l ON l.mint = m.mint
CROSS JOIN LATERAL (
  SELECT v.mc, v.at FROM (VALUES (t.last_mcap_usd, t.price_at, 1), (l.mcap_usd, l.price_at, 2)) v(mc, at, src)
  WHERE v.mc > 0 ORDER BY v.at DESC NULLS LAST, v.src LIMIT 1
) q
LEFT JOIN LATERAL (
  SELECT av.created_at, av.mcap_at_verdict FROM pipzo.ai_verdicts av
  WHERE av.mint = m.mint ORDER BY av.created_at DESC LIMIT 1
) lv ON true
`;

export async function listAutoCandidates(db: AppDb): Promise<{ qualifying: AutoCandidate[]; coolingDown: number; scanned: number }> {
  const rows = asRows<Record<string, unknown>>(await db.execute(CANDIDATE_SQL));
  const recent = asRows<{ mint: string }>(await db.execute(sql`
    SELECT DISTINCT mint FROM public.ai_usage_log
    WHERE feature = ${PIPZO_V01_AI_FEATURE} AND mint IS NOT NULL
      AND created_at > now() - make_interval(mins => ${AUTO_MIN_INTERVAL_MIN})
  `));
  const recentVerdicts = asRows<{ mint: string }>(await db.execute(sql`
    SELECT DISTINCT mint FROM pipzo.ai_verdicts
    WHERE created_at > now() - make_interval(mins => ${AUTO_MIN_INTERVAL_MIN})
  `));
  const cool = new Set([...recent, ...recentVerdicts].map((r) => r.mint));

  const now = Date.now();
  const qualifying: AutoCandidate[] = [];
  let coolingDown = 0;
  for (const r of rows) {
    const curMc = asNumber(r.cur_mc);
    const curAt = asDate(r.cur_at)?.getTime() ?? null;
    if (curMc == null || curMc < AUTO_MIN_MCAP) continue;
    if (curAt == null || now - curAt > AUTO_FRESH_MS) continue;
    const lastVerdictAt = asDate(r.last_verdict_at);
    let baseMc: number | null;
    let baseKind: AutoCandidate["baseKind"];
    if (lastVerdictAt) { baseMc = asNumber(r.last_verdict_mc); baseKind = "last_verdict"; }
    else if (r.locked_at != null) { baseMc = asNumber(r.lock_mc); baseKind = "lock"; }
    else { baseMc = asNumber(r.first_seen_mcap_usd); baseKind = "first_seen"; }
    if (baseMc == null || !(baseMc > 0)) continue;
    const move = curMc / baseMc - 1;
    if (Math.abs(move) < AUTO_MOVE_PCT) continue;
    const mint = String(r.mint);
    if (cool.has(mint)) { coolingDown++; continue; }
    qualifying.push({ mint, symbol: typeof r.symbol === "string" ? r.symbol : null, curMc, curAt, baseMc, baseKind, movePct: move * 100 });
  }
  qualifying.sort((a, b) => Math.abs(b.movePct) - Math.abs(a.movePct));
  return { qualifying, coolingDown, scanned: rows.length };
}

export async function runAutoVerdicts(db: AppDb, opts: { dryRun?: boolean; deadlineMs?: number } = {}) {
  const estimate = await getV01AiCostEstimate(db);
  const { qualifying, coolingDown, scanned } = await listAutoCandidates(db);
  const summary = {
    enabled: isV01AiVerdictEnabled(),
    scanned,
    qualifying: qualifying.length,
    coolingDown,
    todayCalls: estimate.todayCalls,
    dailyCap: estimate.dailyCap,
    top: qualifying.slice(0, 10).map((c) => ({ symbol: c.symbol, mint: c.mint, movePct: Math.round(c.movePct), base: c.baseKind })),
  };
  if (opts.dryRun || !summary.enabled) return { ...summary, ran: [], skipped: opts.dryRun ? "dry_run" : "flag_off" };

  const maxPerRun = Math.max(1, Math.min(5, Number(process.env.PIPZO_V01_AI_AUTO_MAX_PER_RUN || 4)));
  const ran: { mint: string; symbol: string | null; ok: boolean; verdict?: string; error?: string }[] = [];
  for (const c of qualifying) {
    if (ran.length >= maxPerRun) break;
    if (opts.deadlineMs && Date.now() > opts.deadlineMs) break;
    const est = await getV01AiCostEstimate(db);
    if (est.todayCalls >= est.dailyCap) return { ...summary, ran, skipped: "daily_cap" };
    const res = await generateV01AiVerdict(db, c.mint, "auto");
    if (res.ok) ran.push({ mint: c.mint, symbol: c.symbol, ok: true, verdict: res.verdict.verdict });
    else {
      ran.push({ mint: c.mint, symbol: c.symbol, ok: false, error: res.error });
      if (res.status === 429 || res.status === 503) break;
    }
  }
  return { ...summary, ran };
}
