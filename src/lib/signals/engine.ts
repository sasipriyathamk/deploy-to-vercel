import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows, asJson } from "@/lib/db/rows";
import {
  SIGNALS_CONFIG, bandFor, decideBuy, decideOpen, decideReentry,
  type GmgnLite, type SignalType, type SignalsConfig,
} from "@/lib/signals/rules";

/**
 * Paper signals tick. Reads only what the pipeline already stored (tokens + conf80_locks):
 * no external API calls. Signals are append-only; (mint, entry_no, type) is unique so a
 * repeated tick can never double-log. No wallets, no real orders.
 */

type Raw = Record<string, unknown>;
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const gmgnOf = (v: unknown): (GmgnLite & { at?: number }) | null => asJson<GmgnLite & { at?: number }>(v);
const ageMin = (g: { at?: number } | null, now: number) => (g?.at ? (now - Number(g.at)) / 60_000 : null);

export type SignalsTick = { started: string; buys: number; partials: number; exits: number; reentries: number; skipped: Record<string, string>; note?: string };

async function startedAt(db: AppDb): Promise<Date> {
  await db.execute(sql`INSERT INTO gmgn_state (k, v) VALUES ('signals_started_at', ${new Date().toISOString()}) ON CONFLICT (k) DO NOTHING`);
  const rows = asRows<{ v: string }>(await db.execute(sql`SELECT v FROM gmgn_state WHERE k = 'signals_started_at'`));
  return new Date(rows[0]!.v);
}

async function cashUsd(db: AppDb, cfg: SignalsConfig): Promise<number> {
  const rows = asRows<Raw>(await db.execute(sql`
    SELECT COALESCE(SUM(realized_usd), 0) AS realized,
           COALESCE(SUM(CASE WHEN status <> 'closed' THEN size_usd * remaining_fraction ELSE 0 END), 0) AS open_cost
    FROM keel_positions`));
  return cfg.startBankUsd + (num(rows[0]?.realized) ?? 0) - (num(rows[0]?.open_cost) ?? 0);
}

type SignalRow = {
  mint: string; symbol: string | null; type: SignalType; reason: string; confidence: number | null;
  mcap: number; price: number | null; peakMcap: number | null; drawdownPct: number | null; gainPct: number | null;
  sizeUsd: number | null; fraction: number | null; pnlUsd: number | null; tradePnlUsd: number | null;
  entryNo: number; band: string; meta?: Record<string, unknown>;
};

async function logSignal(db: AppDb, s: SignalRow, cfg: SignalsConfig): Promise<number | null> {
  const rows = asRows<{ id: unknown }>(await db.execute(sql`
    INSERT INTO keel_signals (mint, symbol, type, reason, confidence, mcap_usd, price_usd, peak_mcap_usd, drawdown_pct,
      gain_pct, size_usd, fraction, pnl_usd, trade_pnl_usd, entry_no, band, config_version, meta)
    VALUES (${s.mint}, ${s.symbol}, ${s.type}, ${s.reason}, ${s.confidence}, ${s.mcap}, ${s.price}, ${s.peakMcap}, ${s.drawdownPct},
      ${s.gainPct}, ${s.sizeUsd}, ${s.fraction}, ${s.pnlUsd}, ${s.tradePnlUsd}, ${s.entryNo}, ${s.band}, ${cfg.version},
      ${JSON.stringify(s.meta ?? {})}::jsonb)
    ON CONFLICT (mint, entry_no, type) DO NOTHING
    RETURNING id`));
  return rows.length ? num(rows[0]!.id) : null;
}

export async function syncSignals(db: AppDb, cfg: SignalsConfig = SIGNALS_CONFIG): Promise<SignalsTick> {
  const now = Date.now();
  const start = await startedAt(db);
  const tick: SignalsTick = { started: start.toISOString(), buys: 0, partials: 0, exits: 0, reentries: 0, skipped: {} };
  let cash = await cashUsd(db, cfg);

  // 1) BUY: fresh conf80 locks made after the engine started, with no position yet.
  const fresh = asRows<Raw>(await db.execute(sql`
    SELECT c.mint, COALESCE(t.symbol, c.symbol) AS symbol, c.peak_mcap_usd, t.confidence, t.last_mcap_usd, t.last_price_usd, t.gmgn
    FROM conf80_locks c JOIN tokens t ON t.mint = c.mint
    WHERE c.locked_at >= ${start.toISOString()}::timestamptz
      AND c.locked_at > now() - make_interval(mins => ${cfg.buy.freshLockMinutes})
      AND NOT EXISTS (SELECT 1 FROM keel_positions p WHERE p.mint = c.mint)`));
  for (const r of fresh) {
    const mint = String(r.mint);
    const g = gmgnOf(r.gmgn);
    const mcap = num(r.last_mcap_usd);
    const d = decideBuy({ confidence: num(r.confidence), mcap, lockPeakMcap: num(r.peak_mcap_usd), gmgn: g, gmgnAgeMinutes: ageMin(g, now) }, cfg);
    if (!d.ok) { tick.skipped[mint] = d.reason; continue; }
    if (cash < cfg.baseSizeUsd) { tick.skipped[mint] = "paper cash below base size"; continue; }
    const band = bandFor(mcap!, cfg);
    const symbol = (r.symbol as string | null) ?? null;
    const id = await logSignal(db, {
      mint, symbol, type: "BUY", reason: d.reason, confidence: num(r.confidence), mcap: mcap!, price: num(r.last_price_usd),
      peakMcap: mcap!, drawdownPct: 0, gainPct: 0, sizeUsd: cfg.baseSizeUsd, fraction: 1, pnlUsd: null, tradePnlUsd: null,
      entryNo: 1, band,
    }, cfg);
    if (id == null) continue;
    await db.execute(sql`
      INSERT INTO keel_positions (mint, symbol, status, entry_no, band, entry_at, entry_confidence, entry_price_usd, entry_mcap_usd,
        size_usd, remaining_fraction, peak_mcap_usd, peak_at, last_confidence, last_price_usd, last_mcap_usd, gain_pct, drawdown_pct, config_version)
      VALUES (${mint}, ${symbol}, 'open', 1, ${band}, now(), ${num(r.confidence)}, ${num(r.last_price_usd)}, ${mcap}, ${cfg.baseSizeUsd}, 1,
        ${mcap}, now(), ${num(r.confidence)}, ${num(r.last_price_usd)}, ${mcap}, 0, 0, ${cfg.version})
      ON CONFLICT (mint) DO NOTHING`);
    cash -= cfg.baseSizeUsd;
    tick.buys++;
  }

  // 2) Manage positions: open/partial get exits & partials; closed (24h) watch for one re-entry.
  const rows = asRows<Raw>(await db.execute(sql`
    SELECT p.*, COALESCE(t.symbol, p.symbol) AS sym, t.confidence AS t_conf, t.last_mcap_usd AS t_mcap, t.last_price_usd AS t_price, t.gmgn AS t_gmgn,
      (SELECT COUNT(*) FROM keel_signals s WHERE s.mint = p.mint AND s.type IN ('BUY','REENTRY') AND s.created_at > now() - interval '24 hours') AS entries24h
    FROM keel_positions p JOIN tokens t ON t.mint = p.mint
    WHERE p.status <> 'closed' OR p.exit_at > now() - interval '24 hours'`));
  for (const p of rows) {
    const mint = String(p.mint);
    const mcap = num(p.t_mcap);
    if (mcap == null || mcap <= 0) continue;
    const conf = num(p.t_conf);
    const price = num(p.t_price);
    const g = gmgnOf(p.t_gmgn);
    const symbol = (p.sym as string | null) ?? null;
    const entryNo = num(p.entry_no) ?? 1;
    const size = num(p.size_usd) ?? cfg.baseSizeUsd;
    const entryMcap = num(p.entry_mcap_usd)!;
    const band = bandFor(entryMcap, cfg);

    if (p.status === "closed") {
      const high = Math.max(num(p.post_exit_high_mcap) ?? mcap, mcap);
      const low = Math.min(num(p.post_exit_low_mcap) ?? mcap, mcap);
      const exitAt = p.exit_at ? new Date(p.exit_at as string).getTime() : now;
      const d = decideReentry({
        confidence: conf, mcap, postExitHigh: high, postExitLow: low,
        minutesSinceExit: (now - exitAt) / 60_000, entries24h: num(p.entries24h) ?? 0, gmgn: g,
      }, cfg);
      if (d.ok && cash >= cfg.baseSizeUsd) {
        const nb = bandFor(mcap, cfg);
        const id = await logSignal(db, {
          mint, symbol, type: "REENTRY", reason: d.reason, confidence: conf, mcap, price, peakMcap: mcap, drawdownPct: 0, gainPct: 0,
          sizeUsd: cfg.baseSizeUsd, fraction: 1, pnlUsd: null, tradePnlUsd: null, entryNo: entryNo + 1, band: nb,
          meta: { postExitHigh: high, postExitLow: low },
        }, cfg);
        if (id != null) {
          await db.execute(sql`UPDATE keel_positions SET symbol = ${symbol}, status = 'open', entry_no = ${entryNo + 1}, band = ${nb}, entry_at = now(),
            entry_confidence = ${conf}, entry_price_usd = ${price}, entry_mcap_usd = ${mcap}, size_usd = ${cfg.baseSizeUsd}, remaining_fraction = 1,
            partial_taken = false, peak_mcap_usd = ${mcap}, peak_at = now(), last_confidence = ${conf}, last_price_usd = ${price}, last_mcap_usd = ${mcap},
            gain_pct = 0, drawdown_pct = 0, trade_realized_usd = 0, unrealized_usd = 0, exit_at = NULL, exit_mcap_usd = NULL,
            post_exit_high_mcap = NULL, post_exit_low_mcap = NULL, config_version = ${cfg.version}, updated_at = now() WHERE mint = ${mint}`);
          cash -= cfg.baseSizeUsd;
          tick.reentries++;
          continue;
        }
      }
      await db.execute(sql`UPDATE keel_positions SET post_exit_high_mcap = ${high}, post_exit_low_mcap = ${low}, last_confidence = ${conf},
        last_mcap_usd = ${mcap}, last_price_usd = ${price}, updated_at = now() WHERE mint = ${mint}`);
      continue;
    }

    const peak = Math.max(num(p.peak_mcap_usd) ?? mcap, mcap);
    const peakMoved = peak > (num(p.peak_mcap_usd) ?? 0);
    const ratio = mcap / entryMcap;
    const gain = (ratio - 1) * 100;
    const dd = (1 - mcap / peak) * 100;
    let remaining = num(p.remaining_fraction) ?? 1;
    const tradeRealized = num(p.trade_realized_usd) ?? 0;
    const d = decideOpen({ entryMcap, peakMcap: peak, mcap, confidence: conf, partialTaken: Boolean(p.partial_taken), gmgn: g }, cfg);
    const base = { mint, symbol, confidence: conf, mcap, price, peakMcap: peak, drawdownPct: dd, gainPct: gain, entryNo, band };

    if (d.type === "TAKE_PARTIAL") {
      const sold = Math.min(remaining, d.fraction);
      const pnl = size * sold * (ratio - 1);
      const id = await logSignal(db, { ...base, type: "TAKE_PARTIAL", reason: d.reason, sizeUsd: size * sold * ratio, fraction: sold, pnlUsd: pnl, tradePnlUsd: null }, cfg);
      if (id != null) {
        remaining -= sold;
        cash += size * sold * ratio;
        await db.execute(sql`UPDATE keel_positions SET status = 'partial', partial_taken = true, remaining_fraction = ${remaining},
          trade_realized_usd = trade_realized_usd + ${pnl}, realized_usd = realized_usd + ${pnl} WHERE mint = ${mint}`);
        tick.partials++;
      }
    } else if (d.type === "EXIT") {
      const pnl = size * remaining * (ratio - 1);
      const id = await logSignal(db, {
        ...base, type: "EXIT", reason: d.reason, sizeUsd: size * remaining * ratio, fraction: remaining, pnlUsd: pnl, tradePnlUsd: tradeRealized + pnl,
      }, cfg);
      if (id != null) {
        cash += size * remaining * ratio;
        await db.execute(sql`UPDATE keel_positions SET status = 'closed', remaining_fraction = 0, trade_realized_usd = trade_realized_usd + ${pnl},
          realized_usd = realized_usd + ${pnl}, unrealized_usd = 0, exit_at = now(), exit_mcap_usd = ${mcap},
          post_exit_high_mcap = ${mcap}, post_exit_low_mcap = ${mcap} WHERE mint = ${mint}`);
        remaining = 0;
        tick.exits++;
      }
    }
    await db.execute(sql`UPDATE keel_positions SET symbol = ${symbol}, peak_mcap_usd = ${peak},
      peak_at = CASE WHEN ${peakMoved}::boolean THEN now() ELSE peak_at END, last_confidence = ${conf}, last_price_usd = ${price}, last_mcap_usd = ${mcap},
      gain_pct = ${gain}, drawdown_pct = ${dd}, unrealized_usd = ${size * remaining * (ratio - 1)}, updated_at = now() WHERE mint = ${mint}`);
  }
  return tick;
}

/** Never throws; the pipeline tick must not fail because of paper signals. */
export async function runSignalsStep(db: AppDb): Promise<SignalsTick | { note: string }> {
  try {
    return await syncSignals(db);
  } catch (error) {
    console.error("[keel] signals", error);
    return { note: "signals failed" };
  }
}
