import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asRows } from "@/lib/db/rows";
import { SIGNALS_CONFIG } from "@/lib/signals/rules";

type Raw = Record<string, unknown>;
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

export const SIGNAL_TYPES = ["BUY", "TAKE_PARTIAL", "EXIT", "REENTRY"] as const;

export type Signal = {
  id: number; mint: string; symbol: string | null; type: string; reason: string; confidence: number | null;
  mcapUsd: number | null; priceUsd: number | null; peakMcapUsd: number | null; drawdownPct: number | null; gainPct: number | null;
  sizeUsd: number | null; fraction: number | null; pnlUsd: number | null; tradePnlUsd: number | null;
  entryNo: number; band: string | null; configVersion: string; createdAt: string;
  /** "Sandwich" when the token came from the wallet-follow survivor handoff. */
  sourceLabel?: string | null;
};

function toSignal(r: Raw): Signal {
  return {
    id: num(r.id)!, mint: String(r.mint), symbol: (r.symbol as string | null) ?? null, type: String(r.type), reason: String(r.reason),
    confidence: num(r.confidence), mcapUsd: num(r.mcap_usd), priceUsd: num(r.price_usd), peakMcapUsd: num(r.peak_mcap_usd),
    drawdownPct: num(r.drawdown_pct), gainPct: num(r.gain_pct), sizeUsd: num(r.size_usd), fraction: num(r.fraction),
    pnlUsd: num(r.pnl_usd), tradePnlUsd: num(r.trade_pnl_usd), entryNo: num(r.entry_no) ?? 1, band: (r.band as string | null) ?? null,
    configVersion: String(r.config_version), createdAt: iso(r.created_at)!,
  };
}

export type SignalQuery = { since?: string | null; before?: string | null; type?: string | null; limit?: string | null };

/** Newest first. `since` = id (exclusive) or ISO time; `before` = id cursor for older pages. */
export async function listSignals(db: AppDb, q: SignalQuery) {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
  const conds = [sql`TRUE`];
  if (q.since) {
    if (/^\d+$/.test(q.since)) conds.push(sql`id > ${Number(q.since)}`);
    else if (!Number.isNaN(Date.parse(q.since))) conds.push(sql`created_at > ${new Date(q.since).toISOString()}::timestamptz`);
    else throw new Error("bad since");
  }
  if (q.before) {
    if (!/^\d+$/.test(q.before)) throw new Error("bad before");
    conds.push(sql`id < ${Number(q.before)}`);
  }
  if (q.type) {
    const types = q.type.toUpperCase().split(",").filter((t) => (SIGNAL_TYPES as readonly string[]).includes(t));
    if (!types.length) throw new Error("bad type");
    conds.push(sql`type IN (${sql.join(types.map((t) => sql`${t}`), sql`, `)})`);
  }
  const rows = asRows<Raw>(await db.execute(sql`SELECT * FROM keel_signals WHERE ${sql.join(conds, sql` AND `)} ORDER BY id DESC LIMIT ${limit + 1}`));
  const page = rows.slice(0, limit).map(toSignal);
  if (page.length) {
    const mints = JSON.stringify([...new Set(page.map((s) => s.mint))]);
    const tagged = asRows<Raw>(await db.execute(sql`SELECT mint, source_label FROM tokens WHERE source_label IS NOT NULL AND mint IN (SELECT jsonb_array_elements_text(${mints}::jsonb))`).catch(() => []));
    const byMint = new Map(tagged.map((r) => [String(r.mint), String(r.source_label)]));
    for (const s of page) s.sourceLabel = byMint.get(s.mint) ?? null;
  }
  const latest = asRows<Raw>(await db.execute(sql`SELECT MAX(id) AS id FROM keel_signals`));
  return {
    configVersion: SIGNALS_CONFIG.version,
    generatedAt: new Date().toISOString(),
    latestId: num(latest[0]?.id),
    nextBefore: rows.length > limit ? page[page.length - 1]!.id : null,
    count: page.length,
    signals: page,
  };
}

export type Position = {
  mint: string; symbol: string | null; status: string; entryNo: number; band: string | null; entryAt: string | null;
  entryConfidence: number | null; entryMcapUsd: number | null; sizeUsd: number | null; remainingFraction: number | null;
  peakMcapUsd: number | null; lastConfidence: number | null; lastMcapUsd: number | null; gainPct: number | null; drawdownPct: number | null;
  tradeRealizedUsd: number | null; unrealizedUsd: number | null; exitAt: string | null; updatedAt: string | null;
};

export async function positionsSummary(db: AppDb) {
  const rows = asRows<Raw>(await db.execute(sql`SELECT * FROM keel_positions ORDER BY (status = 'closed'), entry_at DESC`));
  const positions: Position[] = rows.map((r) => ({
    mint: String(r.mint), symbol: (r.symbol as string | null) ?? null, status: String(r.status), entryNo: num(r.entry_no) ?? 1,
    band: (r.band as string | null) ?? null, entryAt: iso(r.entry_at), entryConfidence: num(r.entry_confidence), entryMcapUsd: num(r.entry_mcap_usd),
    sizeUsd: num(r.size_usd), remainingFraction: num(r.remaining_fraction), peakMcapUsd: num(r.peak_mcap_usd), lastConfidence: num(r.last_confidence),
    lastMcapUsd: num(r.last_mcap_usd), gainPct: num(r.gain_pct), drawdownPct: num(r.drawdown_pct), tradeRealizedUsd: num(r.trade_realized_usd),
    unrealizedUsd: num(r.unrealized_usd), exitAt: iso(r.exit_at), updatedAt: iso(r.updated_at),
  }));
  const realized = rows.reduce((a, r) => a + (num(r.realized_usd) ?? 0), 0);
  const open = positions.filter((p) => p.status !== "closed");
  const unrealized = open.reduce((a, p) => a + (p.unrealizedUsd ?? 0), 0);
  const openCost = open.reduce((a, p) => a + (p.sizeUsd ?? 0) * (p.remainingFraction ?? 0), 0);
  const exits = asRows<Raw>(await db.execute(sql`SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE trade_pnl_usd > 0) AS w, COUNT(*) AS total_all FROM keel_signals WHERE type = 'EXIT'`));
  const total = asRows<Raw>(await db.execute(sql`SELECT COUNT(*) AS n FROM keel_signals`));
  const started = asRows<Raw>(await db.execute(sql`SELECT v FROM gmgn_state WHERE k = 'signals_started_at'`));
  const closedTrades = num(exits[0]?.n) ?? 0;
  const wins = num(exits[0]?.w) ?? 0;
  const start = SIGNALS_CONFIG.startBankUsd;
  return {
    configVersion: SIGNALS_CONFIG.version,
    generatedAt: new Date().toISOString(),
    paperOnly: true,
    summary: {
      startedAt: (started[0]?.v as string | undefined) ?? null,
      startBankUsd: start,
      cashUsd: start + realized - openCost,
      realizedUsd: realized,
      unrealizedUsd: unrealized,
      equityUsd: start + realized + unrealized,
      pnlPct: ((realized + unrealized) / start) * 100,
      openPositions: open.length,
      closedTrades,
      wins,
      winRatePct: closedTrades ? (wins / closedTrades) * 100 : null,
      totalSignals: num(total[0]?.n) ?? 0,
    },
    open,
    recentlyClosed: positions.filter((p) => p.status === "closed").slice(0, 50),
  };
}

export const SIGNALS_SCHEMA = {
  description: "Keel paper-only trade signals over Conf80 locks. No real orders, no wallets. Mark = market cap.",
  auth: "If KEEL_SIGNALS_TOKEN is set on the server, send `Authorization: Bearer <token>` on every /api/signals* call.",
  endpoints: {
    "GET /api/signals": {
      query: {
        since: "signal id (exclusive) or ISO timestamp; poll with since=<latestId> to get only new signals",
        before: "signal id cursor for older pages (use nextBefore)",
        type: "BUY | TAKE_PARTIAL | EXIT | REENTRY (comma-separated ok)",
        limit: "1-200, default 50",
      },
      order: "newest first (id DESC); ids are monotonic and never reused; rows are append-only",
      returns: "{ configVersion, generatedAt, latestId, nextBefore, count, signals: Signal[] }",
    },
    "GET /api/signals/positions": { returns: "{ configVersion, paperOnly, summary, open: Position[], recentlyClosed: Position[] }" },
    "GET /api/signals/schema": { returns: "this document" },
  },
  signal: {
    id: "number", mint: "string", symbol: "string|null", type: "BUY|TAKE_PARTIAL|EXIT|REENTRY", reason: "string",
    confidence: "number|null (Keel confidence at signal)", mcapUsd: "number", priceUsd: "number|null", peakMcapUsd: "post-entry peak MC",
    drawdownPct: "% below post-entry peak", gainPct: "% vs entry MC", sizeUsd: "paper USD bought (BUY/REENTRY) or proceeds (sells)",
    fraction: "fraction of the original entry size this signal buys/sells", pnlUsd: "realized paper P&L of this sell", tradePnlUsd: "EXIT only: total P&L of the entry",
    entryNo: "1 for BUY, 2+ for REENTRY; (mint, entryNo, type) is unique", band: "early | sweet ($30-60k) | late ($200k-$500k) | conviction ($500k-$50M)", configVersion: "rules version",
    createdAt: "ISO",
  },
  rules: SIGNALS_CONFIG,
};
