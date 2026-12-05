/**
 * Exit alerts for Tradeable locks. Runs inside the Conf80 step (poll, gains, recheck), reads stored data only, no provider calls.
 * Storage and dedupe: lock_exit_alerts, unique on (mint, locked_at, kind). Delivery: the existing ntfy topic (same push channel as
 * Keel Intel lock/update alerts), one push per lock per tick; the app also shows every row on /locks and the token page.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { createdAtOf } from "@/lib/lifecycle/sync";
import { classifyArchetype } from "@/lib/logic/lifecycle";
import {
  EXIT_KINDS,
  TRADE_RULES,
  classifyTrade,
  evaluateExits,
  exitLevels,
  trailPrice,
  type ExitKind,
  type TradeVerdict,
} from "./plan";
import { NTFY_SERVER, NTFY_TIMEOUT_MS, dexscreenerUrl, gmgnUrl, ntfyEnabled, ntfyTopic } from "@/lib/alerts/ntfy";
import { compactUsd } from "@/lib/format";

export const EXIT_PUSH_MAX_ATTEMPTS = 3;
/** Catch-up: a lock first evaluated later than this after the lock is recorded without a push for what is already true. */
export const CATCHUP_AFTER_MIN = 30;

/** Archetype at the lock (token age at lock time, same GMGN/pair-created source the lifecycle uses). */
export function lockArchetype(gmgnCreatedAt: unknown, pairCreatedAt: unknown, lockedAt: Date) {
  const n = gmgnCreatedAt == null || gmgnCreatedAt === "" ? null : Number(gmgnCreatedAt);
  const created = createdAtOf(n != null && Number.isFinite(n) ? { createdAt: n } : null, pairCreatedAt);
  return classifyArchetype(created, lockedAt);
}

/** Verdict for one lock row (needs entry_mcap_usd, entry_momentum, locked_at, pair_created_at, gmgn_created). */
export function verdictFromRow(r: Record<string, unknown>): TradeVerdict & { archetype: string } {
  const lockedAt = asDate(r.locked_at) ?? new Date(0);
  const { archetype } = lockArchetype(r.gmgn_created, r.pair_created_at, lockedAt);
  const v = classifyTrade({ entryMcap: asNumber(r.entry_mcap_usd), momentum: asNumber(r.entry_momentum), archetype });
  return { ...v, archetype };
}

type Candidate = {
  mint: string;
  symbol: string | null;
  lockedAt: Date;
  entry: number;
  cur: number | null;
  peak: number | null;
  priceFresh: boolean;
  firstEval: boolean;
  fired: Set<ExitKind>;
  verdict: TradeVerdict;
};

async function loadCandidates(db: AppDb, now: Date): Promise<Candidate[]> {
  const since = new Date(now.getTime() - TRADE_RULES.watchHours * 3_600_000);
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.mint, COALESCE(c.symbol, t.symbol) AS symbol, c.locked_at, c.entry_mcap_usd, c.entry_momentum, c.trade_watch_at,
      COALESCE(t.last_mcap_usd, c.cur_mcap_usd) AS cur_mcap, c.peak_mcap_usd, GREATEST(t.price_at, t.last_checked_at) AS price_at,
      t.pair_created_at, t.gmgn->>'createdAt' AS gmgn_created,
      COALESCE((SELECT array_agg(a.kind) FROM lock_exit_alerts a WHERE a.mint = c.mint AND a.locked_at = c.locked_at), '{}') AS fired
    FROM conf80_locks c LEFT JOIN tokens t ON t.mint = c.mint
    WHERE c.locked_at > ${since.toISOString()}::timestamptz AND c.entry_mcap_usd > 0 AND c.entry_mcap_usd < ${TRADE_RULES.maxEntryMcap}
      AND c.entry_momentum >= ${TRADE_RULES.minMomentum}`));
  const out: Candidate[] = [];
  for (const r of rows) {
    const verdict = verdictFromRow(r);
    if (verdict.tag !== "tradeable" || !verdict.levels) continue;
    const priceAt = asDate(r.price_at);
    const fired = new Set<ExitKind>();
    const list = Array.isArray(r.fired) ? r.fired : typeof r.fired === "string" ? r.fired.replace(/[{}]/g, "").split(",") : [];
    for (const k of list) if ((EXIT_KINDS as string[]).includes(String(k))) fired.add(k as ExitKind);
    out.push({
      mint: String(r.mint),
      symbol: (r.symbol as string | null) ?? null,
      lockedAt: asDate(r.locked_at)!,
      entry: verdict.levels.entry,
      cur: asNumber(r.cur_mcap),
      peak: asNumber(r.peak_mcap_usd),
      priceFresh: priceAt != null && now.getTime() - priceAt.getTime() <= TRADE_RULES.maxPriceAgeMin * 60_000,
      firstEval: r.trade_watch_at == null,
      fired,
      verdict,
    });
  }
  return out;
}

/** Detect and store the new exit events. Idempotent: the unique key makes a second run a no-op. Returns rows inserted. */
export async function detectExitAlerts(db: AppDb, now = new Date()): Promise<{ watched: number; inserted: number; catchup: number }> {
  const cands = await loadCandidates(db, now);
  let inserted = 0;
  let catchup = 0;
  for (const c of cands) {
    const ageMin = (now.getTime() - c.lockedAt.getTime()) / 60_000;
    const events = evaluateExits({ entry: c.entry, cur: c.cur, peak: c.peak, lockedAt: c.lockedAt, now, priceFresh: c.priceFresh, fired: c.fired });
    const isCatchup = c.firstEval && ageMin > CATCHUP_AFTER_MIN;
    if (c.firstEval) {
      await db.execute(sql`UPDATE conf80_locks SET trade_watch_at = ${now.toISOString()}::timestamptz WHERE mint = ${c.mint} AND trade_watch_at IS NULL`);
    }
    const peak = Math.max(c.peak ?? 0, c.cur ?? 0) || null;
    const exited = c.fired.has("stop") || c.fired.has("trail") || events.some((e) => e.kind === "stop" || e.kind === "trail");
    for (const e of events) {
      // No push for a catch-up row, or for the 3h marker once the position already exited (it is still stored and shown).
      const push = !isCatchup && !(e.kind === "time_3h" && exited);
      const res = asRows<{ id: unknown }>(await db.execute(sql`INSERT INTO lock_exit_alerts
        (mint, locked_at, kind, fired_at, lock_mcap, mcap_usd, peak_mcap_usd, multiple, level_mcap, mode, note, push_status)
        VALUES (${c.mint}, ${c.lockedAt.toISOString()}::timestamptz, ${e.kind}, ${now.toISOString()}::timestamptz, ${c.entry}, ${c.cur}, ${peak},
          ${c.cur != null ? c.cur / c.entry : null}, ${e.levelMcap}, ${isCatchup ? "catchup" : "live"}, ${e.note}, ${push ? "pending" : "none"})
        ON CONFLICT (mint, locked_at, kind) DO NOTHING RETURNING id`));
      if (res.length) {
        inserted += 1;
        if (isCatchup) catchup += 1;
      }
    }
  }
  return { watched: cands.length, inserted, catchup };
}

export function exitPushPayload(rows: { kind: string; note: string | null }[], ctx: {
  mint: string; symbol: string | null; lockMcap: number | null; mcap: number | null; peak: number | null; lockedAt: Date; now: Date; topic: string;
}) {
  const label = ctx.symbol ? `$${ctx.symbol}` : ctx.mint.slice(0, 6);
  const head = rows.some((r) => r.kind === "stop" || r.kind === "trail") ? "🛑" : rows.some((r) => r.kind === "take_half") ? "🎯" : "⏱";
  const kinds = rows.map((r) => (r.kind === "take_half" ? "take half" : r.kind === "stop" ? "stop" : r.kind === "trail" ? "trail exit" : "3h marker"));
  const lv = ctx.lockMcap ? exitLevels(ctx.lockMcap) : null;
  const trail = ctx.lockMcap ? trailPrice(ctx.lockMcap, ctx.peak) : null;
  const hrs = (ctx.now.getTime() - ctx.lockedAt.getTime()) / 3_600_000;
  const lines = [
    ...rows.map((r) => r.note ?? r.kind),
    `Lock ${compactUsd(ctx.lockMcap)} → now ${compactUsd(ctx.mcap)}${ctx.lockMcap && ctx.mcap ? ` (${(ctx.mcap / ctx.lockMcap).toFixed(2)}x)` : ""} · peak ${compactUsd(ctx.peak)} · ${hrs.toFixed(1)}h since lock`,
    lv ? `Levels: 1.5x ${compactUsd(lv.takeHalf)} · stop ${compactUsd(lv.stop)} · trail 30% off peak${trail ? ` ${compactUsd(trail)}` : ""}` : "",
  ].filter(Boolean);
  return {
    topic: ctx.topic,
    title: `${head} KEEL EXIT · ${label} · ${kinds.join(" + ")}`,
    message: lines.join("\n"),
    priority: rows.some((r) => r.kind !== "time_3h") ? 4 : 3,
    tags: ["chart_with_downwards_trend"],
    click: gmgnUrl(ctx.mint),
    actions: [{ action: "view", label: "DexScreener", url: dexscreenerUrl(ctx.mint) }],
  };
}

/** Push pending/failed exit rows (live only, last 2h), one message per lock. Leased so overlapping ticks cannot double-send. */
export async function pushExitAlerts(db: AppDb, options?: { now?: Date; fetcher?: typeof fetch }): Promise<{ sent: number; failed: number }> {
  if (!ntfyEnabled()) return { sent: 0, failed: 0 };
  const now = options?.now ?? new Date();
  const fetcher = options?.fetcher ?? fetch;
  const claimed = asRows<Record<string, unknown>>(await db.execute(sql`
    UPDATE lock_exit_alerts SET push_status = 'sending', push_attempts = push_attempts + 1, claimed_at = ${now.toISOString()}::timestamptz
    WHERE id IN (
      SELECT id FROM lock_exit_alerts
      WHERE mode = 'live' AND push_attempts < ${EXIT_PUSH_MAX_ATTEMPTS}
        AND fired_at > ${now.toISOString()}::timestamptz - interval '2 hours'
        AND (push_status IN ('pending', 'failed')
          OR (push_status = 'sending' AND claimed_at < ${now.toISOString()}::timestamptz - interval '2 minutes'))
      ORDER BY fired_at, id LIMIT 20 FOR UPDATE SKIP LOCKED)
    RETURNING id, mint, locked_at, kind, note, lock_mcap, mcap_usd, peak_mcap_usd, fired_at`));
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of claimed) {
    const key = `${r.mint}|${asDate(r.locked_at)?.toISOString()}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  let sent = 0;
  let failed = 0;
  for (const rows of groups.values()) {
    const first = rows[0]!;
    const sym = asRows<{ symbol: string | null }>(await db.execute(sql`SELECT COALESCE(c.symbol, t.symbol) AS symbol FROM conf80_locks c LEFT JOIN tokens t ON t.mint = c.mint WHERE c.mint = ${String(first.mint)}`))[0]?.symbol ?? null;
    const last = rows[rows.length - 1]!;
    const payload = exitPushPayload(rows.map((r) => ({ kind: String(r.kind), note: (r.note as string | null) ?? null })), {
      mint: String(first.mint), symbol: sym, lockMcap: asNumber(first.lock_mcap), mcap: asNumber(last.mcap_usd), peak: asNumber(last.peak_mcap_usd),
      lockedAt: asDate(first.locked_at)!, now, topic: ntfyTopic(),
    });
    let ok = false;
    let error: string | null = null;
    try {
      const res = await fetcher(NTFY_SERVER, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(NTFY_TIMEOUT_MS) });
      ok = res.ok;
      if (!ok) error = `HTTP ${res.status}`;
    } catch {
      error = "request failed";
    }
    const idList = sql.join(rows.map((r) => sql`${Number(r.id)}`), sql`, `);
    await db.execute(ok
      ? sql`UPDATE lock_exit_alerts SET push_status = 'sent', pushed_at = now(), push_error = NULL WHERE id IN (${idList}) AND push_status = 'sending'`
      : sql`UPDATE lock_exit_alerts SET push_status = 'failed', push_error = ${error} WHERE id IN (${idList}) AND push_status = 'sending'`);
    if (ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}

/** One tick: detect, then push. Never throws (a failed alert must not break the Conf80 step). */
export async function runLockExitAlerts(db: AppDb, options?: { now?: Date; fetcher?: typeof fetch }) {
  try {
    const detected = await detectExitAlerts(db, options?.now);
    const pushed = await pushExitAlerts(db, options);
    return { ...detected, ...pushed };
  } catch (error) {
    console.warn("[keel] exit alerts", error instanceof Error ? error.message.slice(0, 120) : "failed");
    return { watched: 0, inserted: 0, catchup: 0, sent: 0, failed: 0 };
  }
}

export type ExitAlertRow = { kind: ExitKind; at: string; mode: "live" | "catchup"; mcap: number | null; x: number | null; note: string | null; push: string };

export function exitAlertRowFrom(r: Record<string, unknown>): ExitAlertRow {
  return {
    kind: String(r.kind) as ExitKind,
    at: asDate(r.fired_at)!.toISOString(),
    mode: r.mode === "catchup" ? "catchup" : "live",
    mcap: asNumber(r.mcap_usd),
    x: asNumber(r.multiple),
    note: (r.note as string | null) ?? null,
    push: String(r.push_status ?? "none"),
  };
}

/** Recent alert feed for /locks (newest first). */
export async function loadExitFeed(db: AppDb, limit = 40) {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT a.mint, COALESCE(c.symbol, t.symbol) AS symbol, a.kind, a.fired_at, a.mode, a.mcap_usd, a.multiple, a.note, a.push_status
    FROM lock_exit_alerts a LEFT JOIN conf80_locks c ON c.mint = a.mint LEFT JOIN tokens t ON t.mint = a.mint
    ORDER BY a.fired_at DESC, a.id DESC LIMIT ${limit}`));
  return rows.map((r) => ({ mint: String(r.mint), symbol: (r.symbol as string | null) ?? null, ...exitAlertRowFrom(r) }));
}

/** Trade label, levels and stored exit alerts for one locked token (token page). Null when the token has no lock. */
export async function loadTradeCard(db: AppDb, mint: string) {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT c.locked_at, c.entry_mcap_usd, c.entry_momentum, c.peak_mcap_usd, COALESCE(t.last_mcap_usd, c.cur_mcap_usd) AS cur_mcap,
      t.pair_created_at, t.gmgn->>'createdAt' AS gmgn_created,
      (SELECT json_agg(json_build_object('kind', x.kind, 'fired_at', x.fired_at, 'mode', x.mode, 'mcap_usd', x.mcap_usd, 'multiple', x.multiple, 'note', x.note, 'push_status', x.push_status) ORDER BY x.fired_at, x.id)
         FROM lock_exit_alerts x WHERE x.mint = c.mint AND x.locked_at = c.locked_at) AS exit_alerts
    FROM conf80_locks c LEFT JOIN tokens t ON t.mint = c.mint WHERE c.mint = ${mint}`))[0];
  if (!r) return null;
  const verdict = verdictFromRow(r);
  return {
    verdict,
    lockedAt: asDate(r.locked_at)!.toISOString(),
    ageMin: Math.floor((Date.now() - asDate(r.locked_at)!.getTime()) / 60_000),
    entry: asNumber(r.entry_mcap_usd),
    momentum: asNumber(r.entry_momentum),
    peak: asNumber(r.peak_mcap_usd),
    cur: asNumber(r.cur_mcap),
    alerts: (Array.isArray(r.exit_alerts) ? (r.exit_alerts as Record<string, unknown>[]) : []).map(exitAlertRowFrom),
  };
}
