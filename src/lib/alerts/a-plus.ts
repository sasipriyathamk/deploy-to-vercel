/**
 * Persist A+ Catalyst evaluations and send a one-shot Telegram alert
 * the first time a mint qualifies after deploy. Historical qualifiers
 * are backfilled with no Telegram send.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { compactUsd, signedPct } from "@/lib/format";
import {
  A_PLUS_PATH_LABEL,
  evaluateAPlusCatalyst,
  finiteNum,
  type APlusEvaluation,
  type APlusInput,
  type APlusPath,
} from "@/lib/logic/a-plus-catalyst";
import { alertsEnabled } from "./store";
import { NTFY_SERVER, NTFY_TIMEOUT_MS, dexscreenerUrl, gmgnUrl, leaseSend, needsSendSql, ntfyEnabled, ntfyTopic, settleSend } from "./ntfy";
import { sendTelegramMessage } from "./telegram";

export const A_PLUS_KIND = "a_plus";

export type APlusTokenFacts = {
  mint: string;
  symbol?: string | null;
  name?: string | null;
  mcapUsd?: number | null;
  liqUsd?: number | null;
};

type RawCandidate = Record<string, unknown> & { mint: string };

function text(value: unknown, length = 60): string {
  return String(value ?? "Unknown")
    .replace(/[\r\n\x00-\x1f]/g, " ")
    .trim()
    .slice(0, length);
}

function gmgnOf(row: Record<string, unknown>): Record<string, unknown> {
  const g = row.gmgn;
  return g && typeof g === "object" && !Array.isArray(g) ? (g as Record<string, unknown>) : {};
}

/** GMGN safety older than this is treated as missing for A+ (a stale "safe" read must not qualify a token). */
export const A_PLUS_GMGN_MAX_AGE_MS = 60 * 60_000;

/** GMGN snapshot time in ms ("at"), null when absent. */
function gmgnAtMs(g: Record<string, unknown>): number | null {
  const at = finiteNum(g.at);
  return at == null ? null : at < 1e12 ? at * 1000 : at;
}

export function aPlusInputFromSources(row: Record<string, unknown>, now = new Date()): APlusInput {
  const g = gmgnOf(row);
  const at = gmgnAtMs(g);
  const safetyFresh = at == null || now.getTime() - at <= A_PLUS_GMGN_MAX_AGE_MS;
  const pairCreatedAt =
    (row.pair_created_at as Date | string | number | null | undefined) ??
    (row.pairCreatedAt as Date | string | number | null | undefined) ??
    finiteNum(g.createdAt);
  return {
    mcapUsd: finiteNum(row.last_mcap_usd) ?? finiteNum(row.mcapUsd) ?? finiteNum(g.mcapUsd),
    liqUsd: finiteNum(row.last_liq_usd) ?? finiteNum(row.liqUsd) ?? finiteNum(g.liqUsd),
    safety: (safetyFresh ? finiteNum(g.safety) : null) ?? finiteNum(row.safety),
    top10Pct: finiteNum(row.top10_pct) ?? finiteNum(row.top10Pct),
    gmgnTop10Rate: finiteNum(g.top10Rate),
    pairCreatedAt,
    now,
    dexVolH1: finiteNum(row.last_vol_h1) ?? finiteNum(row.volH1) ?? finiteNum(row.dexVolH1),
    gmgnVolMcap: finiteNum(g.volMcap),
    buyPressure: finiteNum(g.buyPressure),
    buysH1: finiteNum(g.buys1h) ?? finiteNum(row.last_buys_h1) ?? finiteNum(row.buysH1),
    sellsH1: finiteNum(g.sells1h) ?? finiteNum(row.last_sells_h1) ?? finiteNum(row.sellsH1),
    priceChange1hPct: finiteNum(row.last_price_change_h1) ?? finiteNum(row.priceChange1hPct) ?? finiteNum(g.change1h),
  };
}

function fmtVolMc(n: number | null): string {
  return n == null || !Number.isFinite(n) ? "—" : n.toFixed(2);
}

function fmtPct(n: number | null, digits = 1): string {
  return n == null || !Number.isFinite(n) ? "—" : `${n.toFixed(digits)}%`;
}

function fmtAgeHours(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 24) return `${n.toFixed(1)}h`;
  return `${n.toFixed(1)}h (${(n / 24).toFixed(1)}d)`;
}

export function aPlusTelegramMessage(
  facts: APlusTokenFacts,
  evaluation: APlusEvaluation,
): string {
  const path = evaluation.path ? A_PLUS_PATH_LABEL[evaluation.path] : "—";
  const m = evaluation.metrics;
  const ticker = facts.symbol ? `$${text(facts.symbol, 40)}` : text(facts.mint, 12);
  const mint = facts.mint;
  return [
    `⚡ A+ CATALYST · ${ticker}`,
    `Path: ${path}`,
    "",
    `🏦 MC ${compactUsd(facts.mcapUsd ?? null)} · Liq/MC ${fmtPct(m.liqMcPct)}`,
    `📈 1h Vol/MC ${fmtVolMc(m.volMc)} · Buy Pressure ${fmtPct(m.buyPressurePct, 0)}`,
    `🛡 Safety ${m.safety == null ? "—" : Math.round(m.safety)} · Top-10 ${fmtPct(m.top10Pct)}`,
    `⏱ Pair Age ${fmtAgeHours(m.pairAgeHours)} · 1h ${signedPct(m.priceChange1hPct)}`,
    "",
    `🔗 DexScreener https://dexscreener.com/solana/${encodeURIComponent(mint)}`,
    `🔗 RugCheck https://rugcheck.xyz/tokens/${encodeURIComponent(mint)}`,
    `🔗 Luminos https://luminos.capital`,
  ].join("\n");
}

function telegramReady(): boolean {
  return (
    alertsEnabled() &&
    !!process.env.TELEGRAM_BOT_TOKEN?.trim() &&
    !!process.env.TELEGRAM_CHAT_ID?.trim()
  );
}

async function loadCandidates(db: AppDb): Promise<RawCandidate[]> {
  return asRows<RawCandidate>(await db.execute(sql`
    SELECT t.mint, t.symbol, t.name, t.last_mcap_usd, t.last_liq_usd, t.last_vol_h1,
           t.last_buys_h1, t.last_sells_h1, t.last_price_change_h1, t.pair_created_at,
           t.top10_pct, t.confidence, t.gmgn,
           (c.mint IS NOT NULL) AS locked
    FROM tokens t
    LEFT JOIN conf80_locks c ON c.mint = t.mint
    WHERE c.mint IS NOT NULL OR t.confidence > 80
  `));
}

async function upsertEval(
  db: AppDb,
  mint: string,
  ev: APlusEvaluation,
  at: Date,
): Promise<void> {
  const first = ev.qualified ? at : null;
  await db.execute(sql`
    INSERT INTO a_plus_evals (
      mint, qualified, path, fail_reasons, metrics, evaluated_at,
      first_qualified_at, last_qualified_at, qualified_path, qualified_metrics
    )
    VALUES (
      ${mint}, ${ev.qualified}, ${ev.path}, ${JSON.stringify(ev.failReasons)}::jsonb,
      ${JSON.stringify(ev.metrics)}::jsonb, ${at}, ${first}, ${first},
      ${ev.qualified ? ev.path : null}, ${ev.qualified ? JSON.stringify(ev.metrics) : null}::jsonb
    )
    ON CONFLICT (mint) DO UPDATE SET
      qualified = EXCLUDED.qualified,
      path = EXCLUDED.path,
      fail_reasons = EXCLUDED.fail_reasons,
      metrics = EXCLUDED.metrics,
      evaluated_at = EXCLUDED.evaluated_at,
      first_qualified_at = COALESCE(a_plus_evals.first_qualified_at, EXCLUDED.first_qualified_at),
      qualified_path = CASE WHEN a_plus_evals.first_qualified_at IS NULL AND EXCLUDED.qualified THEN EXCLUDED.path ELSE a_plus_evals.qualified_path END,
      qualified_metrics = CASE WHEN a_plus_evals.first_qualified_at IS NULL AND EXCLUDED.qualified THEN EXCLUDED.metrics ELSE a_plus_evals.qualified_metrics END,
      last_qualified_at = CASE
        WHEN EXCLUDED.qualified THEN EXCLUDED.evaluated_at
        ELSE a_plus_evals.last_qualified_at
      END
  `);
}

async function alreadyBackfilled(db: AppDb): Promise<boolean> {
  const rows = asRows<{ backfilled_at: Date | string | null }>(
    await db.execute(sql`SELECT backfilled_at FROM a_plus_state WHERE id = 1`),
  );
  return rows[0]?.backfilled_at != null;
}

async function markBackfilled(db: AppDb): Promise<number> {
  const claimed = asRows<{ mint: string }>(await db.execute(sql`
    INSERT INTO keel_notifications (mint, kind, notified_at)
    SELECT mint, ${A_PLUS_KIND}, now() FROM a_plus_evals WHERE qualified = true
    ON CONFLICT (mint, kind) DO NOTHING
    RETURNING mint
  `));
  await db.execute(sql`
    UPDATE a_plus_evals SET alert_status = 'backfilled'
    WHERE qualified = true AND alert_status = 'none'
  `);
  await db.execute(sql`
    UPDATE a_plus_state SET backfilled_at = now() WHERE id = 1 AND backfilled_at IS NULL
  `);
  return claimed.length;
}

async function claimAPlus(db: AppDb, mint: string): Promise<boolean> {
  const rows = asRows<{ mint: string }>(await db.execute(sql`
    INSERT INTO keel_notifications (mint, kind) VALUES (${mint}, ${A_PLUS_KIND})
    ON CONFLICT (mint, kind) DO NOTHING
    RETURNING mint
  `));
  return rows.length > 0;
}

export type APlusStepResult = {
  evaluated: number;
  qualified: number;
  backfilled: number;
  sent: number;
  note?: string;
};

/** Evaluate Conf80-locked / active Conf80 tokens. Never throws. */
export async function runAPlusStep(
  db: AppDb,
  options?: { fetcher?: typeof fetch; now?: Date },
): Promise<APlusStepResult> {
  const result: APlusStepResult = { evaluated: 0, qualified: 0, backfilled: 0, sent: 0 };
  try {
    const now = options?.now ?? new Date();
    const wasBackfilled = await alreadyBackfilled(db);
    const rows = await loadCandidates(db);
    const qualified: { row: RawCandidate; ev: APlusEvaluation }[] = [];
    for (const row of rows) {
      if (!row.mint) continue;
      const ev = evaluateAPlusCatalyst(aPlusInputFromSources(row, now));
      result.evaluated += 1;
      if (ev.qualified) {
        result.qualified += 1;
        qualified.push({ row, ev });
      }
      await upsertEval(db, String(row.mint), ev, now);
    }

    // A+ at lock = the first evaluation at/after the lock (same tick as the lock). Later qualifiers stay "later A+".
    await db.execute(sql`UPDATE conf80_locks c SET a_plus_at_lock = e.qualified
      FROM a_plus_evals e WHERE e.mint = c.mint AND c.a_plus_at_lock IS NULL AND e.evaluated_at >= c.locked_at`);

    if (!wasBackfilled) {
      result.backfilled = await markBackfilled(db);
      result.note = "backfilled historical A+ locks; no Telegram sent";
      return result;
    }

    if (!telegramReady()) {
      // No Telegram configured: A+ alerts go to the existing ntfy topic, locked tokens only, recorded in keel_notifications.
      if (!ntfyEnabled()) {
        result.note = "telegram and ntfy disabled";
        return result;
      }
      result.sent = await sendAPlusNtfy(db, qualified, options?.fetcher ?? fetch);
      result.note = "a+ via ntfy";
      return result;
    }

    const fetcher = options?.fetcher ?? fetch;
    for (const { row, ev } of qualified) {
      const mint = String(row.mint);
      try {
        if (!(await claimAPlus(db, mint))) continue;
      } catch (error) {
        console.warn("[keel] a+ claim failed", error instanceof Error ? error.message : "error");
        continue;
      }
      const message = aPlusTelegramMessage(
        {
          mint,
          symbol: typeof row.symbol === "string" ? row.symbol : null,
          name: typeof row.name === "string" ? row.name : null,
          mcapUsd: finiteNum(row.last_mcap_usd),
          liqUsd: finiteNum(row.last_liq_usd),
        },
        ev,
      );
      const outcome = await sendTelegramMessage(message, fetcher);
      if (outcome.state === "sent") {
        result.sent += 1;
        await db.execute(sql`
          UPDATE a_plus_evals SET alert_status = 'sent' WHERE mint = ${mint} AND alert_status = 'none'
        `);
      } else {
        console.warn("[keel] a+ telegram", outcome.reason ?? outcome.state);
        await db.execute(sql`
          UPDATE a_plus_evals SET alert_status = 'pending' WHERE mint = ${mint} AND alert_status = 'none'
        `);
      }
    }
    return result;
  } catch (error) {
    console.error("[keel] a+", error);
    return { ...result, note: "a+ step failed" };
  }
}

async function sendAPlusNtfy(db: AppDb, qualified: { row: RawCandidate; ev: APlusEvaluation }[], fetcher: typeof fetch): Promise<number> {
  const locked = qualified.filter(({ row }) => row.locked === true || row.locked === "t");
  if (!locked.length) return 0;
  const due = new Set(asRows<{ mint: string }>(await db.execute(sql`SELECT c.mint FROM conf80_locks c
    WHERE c.mint IN (SELECT jsonb_array_elements_text(${JSON.stringify(locked.map((q) => q.row.mint))}::jsonb))
      AND ${sql.raw(needsSendSql("c.mint", A_PLUS_KIND))}`)).map((r) => r.mint));
  let sent = 0;
  for (const { row, ev } of locked.slice(0, 10)) {
    const mint = String(row.mint);
    if (!due.has(mint) || !(await leaseSend(db, mint, A_PLUS_KIND))) continue;
    const message = aPlusTelegramMessage({ mint, symbol: typeof row.symbol === "string" ? row.symbol : null,
      mcapUsd: finiteNum(row.last_mcap_usd), liqUsd: finiteNum(row.last_liq_usd) }, ev);
    const [title, ...body] = message.split("\n");
    let ok = false;
    let error: string | null = null;
    try {
      const res = await fetcher(NTFY_SERVER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic: ntfyTopic(), title, message: body.filter((l) => !l.startsWith("🔗")).join("\n").trim(), priority: 4,
          tags: ["zap"], click: gmgnUrl(mint), actions: [{ action: "view", label: "DexScreener", url: dexscreenerUrl(mint) }] }),
        signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
      });
      ok = res.ok;
      if (!ok) error = `HTTP ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : "error";
    }
    await settleSend(db, mint, A_PLUS_KIND, ok, error);
    await db.execute(sql`UPDATE a_plus_evals SET alert_status = ${ok ? "sent" : "pending"} WHERE mint = ${mint} AND alert_status IN ('none', 'pending')`);
    if (ok) sent += 1;
  }
  return sent;
}

export function aPlusPathLabel(path: APlusPath | null | undefined): string {
  return path ? A_PLUS_PATH_LABEL[path] : "—";
}
