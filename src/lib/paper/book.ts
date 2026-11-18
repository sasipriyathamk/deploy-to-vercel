/**
 * Keel paper book, ported from omotrades-paper auto mode (tokens-table @ 380f168).
 *
 * Rule (config in kp_meta k='buy_mode', no redeploy needed to change):
 *   mode "auto" (default): every token that reaches Keel's first alert after the book epoch gets ONE decision.
 *     - buy a fixed $ticketUsd (default $25) when entry market cap < maxMcapUsd (default $500k)
 *       and the token is at least minAgeH (default 1h) old at decision time
 *     - otherwise it is written to the read-only skip log with the reason
 *   Every open position is sold in full at takeProfitX (default 2x) vs our entry, checked every run.
 *   mode "paused": decisions are logged as skipped ("buys paused"), open positions are still marked / sold.
 * Fills are simulated at the DexScreener mark with slippage (default 100 bps) and Moby's fee (0.75%, $0.90 min).
 * Starts with $1,000 virtual cash. When cash can't cover a ticket, a labelled $1,000 virtual top-up is recorded
 * (not profit), so the rule never stops on cash. This is paper only: no wallet, no keys, no real orders.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { getDexSnapshots } from "@/lib/market";

export type PaperConfig = {
  mode: "auto" | "paused";
  ticketUsd: number;
  maxMcapUsd: number;
  minAgeH: number;
  takeProfitX: number;
  startUsd: number;
  slippageBps: number;
  feePct: number;
  feeMinUsd: number;
};

export const PAPER_DEFAULTS: PaperConfig = {
  mode: "auto",
  ticketUsd: 25,
  maxMcapUsd: 500_000,
  minAgeH: 1,
  takeProfitX: 2,
  startUsd: 1000,
  slippageBps: 100,
  feePct: 0.75,
  feeMinUsd: 0.9,
};

const pos = (v: unknown, d: number) => (Number(v) > 0 ? Number(v) : d);

export async function paperConfig(db: AppDb): Promise<PaperConfig> {
  const rows = asRows<{ v: Record<string, unknown> }>(await db.execute(sql`SELECT v FROM kp_meta WHERE k = 'buy_mode'`));
  const v = rows[0]?.v ?? {};
  return {
    mode: v["mode"] === "paused" ? "paused" : "auto",
    ticketUsd: pos(v["ticketUsd"], PAPER_DEFAULTS.ticketUsd),
    maxMcapUsd: pos(v["maxMcapUsd"], PAPER_DEFAULTS.maxMcapUsd),
    minAgeH: v["minAgeH"] != null && Number(v["minAgeH"]) >= 0 ? Number(v["minAgeH"]) : PAPER_DEFAULTS.minAgeH,
    takeProfitX: Number(v["takeProfitX"]) > 1 ? Number(v["takeProfitX"]) : PAPER_DEFAULTS.takeProfitX,
    startUsd: pos(v["startUsd"], PAPER_DEFAULTS.startUsd),
    slippageBps: v["slippageBps"] != null && Number(v["slippageBps"]) >= 0 ? Number(v["slippageBps"]) : PAPER_DEFAULTS.slippageBps,
    feePct: v["feePct"] != null && Number(v["feePct"]) >= 0 ? Number(v["feePct"]) : PAPER_DEFAULTS.feePct,
    feeMinUsd: v["feeMinUsd"] != null && Number(v["feeMinUsd"]) >= 0 ? Number(v["feeMinUsd"]) : PAPER_DEFAULTS.feeMinUsd,
  };
}

/** Book epoch: only tokens whose first alert is at/after this time are considered. Set once, on the first run. */
export async function paperEpoch(db: AppDb): Promise<Date> {
  await db.execute(sql`INSERT INTO kp_meta (k, v) VALUES ('epoch', jsonb_build_object('at', now())) ON CONFLICT (k) DO NOTHING`);
  const rows = asRows<{ v: { at?: string } }>(await db.execute(sql`SELECT v FROM kp_meta WHERE k = 'epoch'`));
  return asDate(rows[0]?.v?.at) ?? new Date();
}

export async function paperCash(db: AppDb, cfg: PaperConfig) {
  const rows = asRows<{ side: string; usd: unknown; fee: unknown }>(
    await db.execute(sql`SELECT side, COALESCE(SUM(usd_value),0) AS usd, COALESCE(SUM(fee_usd),0) AS fee FROM kp_fills GROUP BY side`),
  );
  const topups = asNumber(asRows<{ n: unknown }>(await db.execute(sql`SELECT COALESCE(SUM(amount),0) AS n FROM kp_capital_events`))[0]?.n) ?? 0;
  let bought = 0;
  let soldNet = 0;
  for (const r of rows) {
    if (r.side === "buy") bought = (asNumber(r.usd) ?? 0) + (asNumber(r.fee) ?? 0);
    else soldNet = (asNumber(r.usd) ?? 0) - (asNumber(r.fee) ?? 0);
  }
  const funded = cfg.startUsd + topups;
  return { funded, topups, cash: funded - bought + soldNet, bought, soldNet };
}

function fee(cfg: PaperConfig, usd: number) {
  return Math.max(cfg.feeMinUsd, (usd * cfg.feePct) / 100);
}

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

type Candidate = {
  mint: string;
  symbol: string | null;
  name: string | null;
  first_alert_at: unknown;
  first_seen_at: unknown;
  last_mcap_usd: unknown;
  last_price_usd: unknown;
  last_liq_usd: unknown;
  confidence: unknown;
  score: unknown;
};

/** One paper pass: decide new first-alert tokens, then mark open positions and take profit. Never throws. */
export async function runPaperStep(db: AppDb): Promise<{ decided: number; bought: number; sold: number; note?: string }> {
  try {
    const cfg = await paperConfig(db);
    const epoch = await paperEpoch(db);
    const candidates = asRows<Candidate>(
      await db.execute(sql`SELECT t.mint, t.symbol, t.name, t.first_alert_at, t.first_seen_at, t.last_mcap_usd, t.last_price_usd,
          t.last_liq_usd, t.confidence, t.score
        FROM tokens t
        WHERE t.first_alert_at IS NOT NULL AND t.first_alert_at >= ${epoch.toISOString()}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM kp_decisions d WHERE d.mint = t.mint)
        ORDER BY t.first_alert_at ASC LIMIT 15`),
    );
    const open = asRows<{ mint: string; symbol: string | null; entry_price: unknown; tokens: unknown; peak_price: unknown }>(
      await db.execute(sql`SELECT mint, symbol, entry_price, tokens, peak_price FROM kp_positions WHERE status = 'open' ORDER BY marked_at ASC NULLS FIRST LIMIT 15`),
    );
    if (!candidates.length && !open.length) return { decided: 0, bought: 0, sold: 0 };
    const snaps = await getDexSnapshots(db, [...candidates.map((c) => c.mint), ...open.map((o) => o.mint)]);
    const now = Date.now();
    let decided = 0;
    let bought = 0;
    let sold = 0;

    for (const c of candidates) {
      const snap = snaps.get(c.mint);
      const price = snap?.priceUsd ?? asNumber(c.last_price_usd);
      const mc = snap?.mcapUsd ?? asNumber(c.last_mcap_usd);
      const liq = snap?.liqUsd ?? asNumber(c.last_liq_usd);
      const seen = asDate(c.first_seen_at);
      const ageH = seen ? (now - seen.getTime()) / 3_600_000 : null;
      let action = "skipped";
      let reason: string;
      if (cfg.mode === "paused") reason = "buys paused";
      else if (!(price && price > 0)) reason = "no price";
      else if (mc == null) reason = "MC unknown";
      else if (!(mc < cfg.maxMcapUsd)) reason = `MC ${fmtUsd(mc)} >= ${fmtUsd(cfg.maxMcapUsd)} cap`;
      else if (ageH == null || ageH < cfg.minAgeH) reason = `<${cfg.minAgeH}h old (${ageH == null ? "age unknown" : `${Math.round(ageH * 60)} min`})`;
      else {
        action = "bought";
        reason = `auto buy $${cfg.ticketUsd} (MC ${fmtUsd(mc)} < ${fmtUsd(cfg.maxMcapUsd)}, age ${ageH.toFixed(1)}h)`;
      }
      const claimed = asRows<{ mint: string }>(
        await db.execute(sql`INSERT INTO kp_decisions (mint, symbol, name, passed_at, age_h, price_usd, mcap_usd, liq_usd, confidence, score, action, reason)
          VALUES (${c.mint}, ${c.symbol}, ${c.name}, ${asDate(c.first_alert_at)?.toISOString() ?? null}::timestamptz, ${ageH}, ${price}, ${mc}, ${liq},
            ${asNumber(c.confidence)}, ${asNumber(c.score)}, ${action}, ${reason})
          ON CONFLICT (mint) DO NOTHING RETURNING mint`),
      );
      if (!claimed.length) continue;
      decided += 1;
      if (action !== "bought" || !price) continue;
      const fillPrice = price * (1 + cfg.slippageBps / 10_000);
      const usd = cfg.ticketUsd;
      const f = fee(cfg, usd);
      const book = await paperCash(db, cfg);
      if (book.cash < usd + f) {
        await db.execute(sql`INSERT INTO kp_capital_events (id, amount, reason)
          VALUES (${`auto-topup:${now}:${c.mint}`}, 1000, 'auto book top-up so the rule never stops on cash; not trading profit') ON CONFLICT (id) DO NOTHING`);
      }
      const tokens = usd / fillPrice;
      await db.execute(sql`INSERT INTO kp_positions (mint, symbol, entry_price, entry_mcap, tokens, cost_usd, fees_usd, cur_price, cur_mcap, marked_at, peak_price, peak_at)
        VALUES (${c.mint}, ${c.symbol}, ${fillPrice}, ${mc}, ${tokens}, ${usd + f}, ${f}, ${price}, ${mc}, now(), ${price}, now())
        ON CONFLICT (mint) DO NOTHING`);
      await db.execute(sql`INSERT INTO kp_fills (mint, symbol, side, usd_value, token_amount, price_usd, fee_usd, reason)
        VALUES (${c.mint}, ${c.symbol}, 'buy', ${usd}, ${tokens}, ${fillPrice}, ${f}, ${reason})`);
      bought += 1;
    }

    for (const o of open) {
      const snap = snaps.get(o.mint);
      const price = snap?.priceUsd;
      if (!(price && price > 0)) continue;
      const entry = asNumber(o.entry_price) ?? 0;
      const tokens = asNumber(o.tokens) ?? 0;
      await db.execute(sql`UPDATE kp_positions SET cur_price = ${price}, cur_mcap = ${snap?.mcapUsd ?? null}, marked_at = now(),
          peak_at = CASE WHEN peak_price IS NULL OR ${price} > peak_price THEN now() ELSE peak_at END,
          peak_price = GREATEST(COALESCE(peak_price, 0), ${price})
        WHERE mint = ${o.mint} AND status = 'open'`);
      if (!(entry > 0 && price >= cfg.takeProfitX * entry)) continue;
      const exitPrice = price * (1 - cfg.slippageBps / 10_000);
      const gross = tokens * exitPrice;
      const f = fee(cfg, gross);
      const why = `take profit at ${cfg.takeProfitX}x vs entry`;
      const closed = asRows<{ cost_usd: unknown }>(
        await db.execute(sql`UPDATE kp_positions SET status = 'closed', closed_at = now(), exit_price = ${exitPrice},
            proceeds_usd = ${gross - f}, fees_usd = fees_usd + ${f}, realized_pnl_usd = ${gross - f} - cost_usd, exit_reason = ${why}
          WHERE mint = ${o.mint} AND status = 'open' RETURNING cost_usd`),
      );
      if (!closed.length) continue;
      await db.execute(sql`INSERT INTO kp_fills (mint, symbol, side, usd_value, token_amount, price_usd, fee_usd, reason)
        VALUES (${o.mint}, ${o.symbol}, 'sell', ${gross}, ${tokens}, ${exitPrice}, ${f}, ${why})`);
      sold += 1;
    }
    return { decided, bought, sold };
  } catch (error) {
    const message = error instanceof Error ? error.message : "paper step failed";
    console.warn(`[keel] paper step failed ${message.replace(/[A-Za-z0-9_-]{30,}/g, "[redacted]").slice(0, 160)}`);
    return { decided: 0, bought: 0, sold: 0, note: "paper step failed" };
  }
}

/** Read-only summary for /api/paper and the /paper page. */
export async function paperSummary(db: AppDb) {
  const cfg = await paperConfig(db);
  const epochRows = asRows<{ v: { at?: string } }>(await db.execute(sql`SELECT v FROM kp_meta WHERE k = 'epoch'`));
  const book = await paperCash(db, cfg);
  const positions = asRows<Record<string, unknown>>(
    await db.execute(sql`SELECT p.*, d.passed_at, d.age_h, d.confidence, d.score
      FROM kp_positions p LEFT JOIN kp_decisions d ON d.mint = p.mint ORDER BY p.opened_at DESC LIMIT 500`),
  ).map((p) => {
    const entry = asNumber(p.entry_price) ?? 0;
    const tokens = asNumber(p.tokens) ?? 0;
    const cur = asNumber(p.cur_price);
    const value = p.status === "open" && cur != null ? tokens * cur : null;
    return {
      mint: String(p.mint),
      symbol: (p.symbol as string | null) ?? null,
      status: String(p.status),
      openedAt: asDate(p.opened_at)?.toISOString() ?? null,
      passedAt: asDate(p.passed_at)?.toISOString() ?? null,
      ageH: asNumber(p.age_h),
      confidence: asNumber(p.confidence),
      score: asNumber(p.score),
      entryPrice: entry,
      entryMcap: asNumber(p.entry_mcap),
      curPrice: cur,
      curMcap: asNumber(p.cur_mcap),
      markedAt: asDate(p.marked_at)?.toISOString() ?? null,
      peakPrice: asNumber(p.peak_price),
      costUsd: asNumber(p.cost_usd) ?? 0,
      feesUsd: asNumber(p.fees_usd) ?? 0,
      valueUsd: value,
      gainPct: entry > 0 && cur != null ? (cur / entry - 1) * 100 : null,
      peakGainPct: entry > 0 && asNumber(p.peak_price) != null ? ((asNumber(p.peak_price) as number) / entry - 1) * 100 : null,
      closedAt: asDate(p.closed_at)?.toISOString() ?? null,
      exitPrice: asNumber(p.exit_price),
      proceedsUsd: asNumber(p.proceeds_usd),
      realizedPnlUsd: asNumber(p.realized_pnl_usd),
      exitReason: (p.exit_reason as string | null) ?? null,
    };
  });
  const decisions = asRows<Record<string, unknown>>(
    await db.execute(sql`SELECT * FROM kp_decisions ORDER BY decided_at DESC LIMIT 1000`),
  ).map((d) => ({
    mint: String(d.mint),
    symbol: (d.symbol as string | null) ?? null,
    name: (d.name as string | null) ?? null,
    passedAt: asDate(d.passed_at)?.toISOString() ?? null,
    decidedAt: asDate(d.decided_at)?.toISOString() ?? null,
    ageH: asNumber(d.age_h),
    priceUsd: asNumber(d.price_usd),
    mcapUsd: asNumber(d.mcap_usd),
    liqUsd: asNumber(d.liq_usd),
    confidence: asNumber(d.confidence),
    score: asNumber(d.score),
    action: String(d.action),
    reason: String(d.reason),
  }));
  const openValue = positions.reduce((s, p) => s + (p.valueUsd ?? 0), 0);
  const openCost = positions.filter((p) => p.status === "open").reduce((s, p) => s + p.costUsd, 0);
  const realized = positions.reduce((s, p) => s + (p.realizedPnlUsd ?? 0), 0);
  const skipped = decisions.filter((d) => d.action === "skipped");
  const skipBuckets: Record<string, number> = {};
  for (const d of skipped) {
    const key = d.reason.startsWith("MC ") ? "MC at/above cap" : d.reason.startsWith("<") ? "too young" : d.reason;
    skipBuckets[key] = (skipBuckets[key] ?? 0) + 1;
  }
  return {
    config: cfg,
    epochAt: epochRows[0]?.v?.at ?? null,
    book: {
      startUsd: cfg.startUsd,
      fundedUsd: book.funded,
      topupsUsd: book.topups,
      cashUsd: book.cash,
      openValueUsd: openValue,
      openCostUsd: openCost,
      equityUsd: book.cash + openValue,
      realizedPnlUsd: realized,
      unrealizedPnlUsd: openValue - openCost,
      totalPnlUsd: book.cash + openValue - book.funded,
      open: positions.filter((p) => p.status === "open").length,
      closed: positions.filter((p) => p.status !== "open").length,
      decided: decisions.length,
      bought: decisions.filter((d) => d.action === "bought").length,
      skipped: skipped.length,
    },
    skipBuckets,
    positions,
    decisions,
  };
}
