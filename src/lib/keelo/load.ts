import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { KEELO, stopPrice, tp2For } from "./rules";
import { WIN_RATE_LOSS_X } from "@/lib/intel/stats";

export type KeeloPos = {
  id: number; mint: string; symbol: string; tier: string; reason: string; status: string; closeReason: string | null;
  openedAt: number; closedAt: number | null; cost: number; proceeds: number; qtyOpen: number; entryPrice: number;
  entryMcap: number | null; nowMcap: number | null; nowPrice: number | null; priceAt: number | null; peakX: number; nowX: number | null;
  openValue: number; pnl: number; pnlPct: number; targetX: number; tp1Done: boolean; tp2Done: boolean; next: string; stopX: number;
};
export type KeeloTrade = { at: number; mint: string; symbol: string; side: string; kind: string; usd: number; mcap: number | null; x: number | null; reason: string | null };
export type KeeloWatch = { mint: string; symbol: string; status: string; tier: string; reason: string; created: number; expires: number | null; refMcap: number | null; nowMcap: number | null; closeReason: string | null };
export type KeeloView = {
  bankroll: number; cash: number; openValue: number; equity: number; pnl: number; realized: number;
  positions: KeeloPos[]; open: KeeloPos[]; closed: KeeloPos[]; trades: KeeloTrade[]; watching: KeeloWatch[]; recent: KeeloWatch[];
  winRate: number | null; wins: number; hit2x: number; total: number; lastRun: { at: number; summary: Record<string, unknown>; error: string | null } | null;
};

const ms = (v: unknown) => asDate(v)?.getTime() ?? null;

export async function loadKeelo(db: AppDb): Promise<KeeloView> {
  const [posR, trR, wR, runR] = await Promise.all([
    db.execute(sql`SELECT * FROM keelo_positions ORDER BY opened_at DESC`),
    db.execute(sql`SELECT t.*, p.symbol FROM keelo_trades t JOIN keelo_positions p ON p.id = t.position_id ORDER BY t.at DESC, t.id DESC LIMIT 60`),
    db.execute(sql`SELECT w.*, t.symbol AS tsym, t.last_mcap_usd AS now_mcap FROM keelo_watchlist w LEFT JOIN tokens t ON t.mint = w.mint
      WHERE w.status = 'watching' OR w.created_at > now() - interval '24 hours' ORDER BY w.created_at DESC LIMIT 80`),
    db.execute(sql`SELECT started_at, summary, error FROM keelo_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`),
  ]);
  const positions: KeeloPos[] = asRows<Record<string, unknown>>(posR).map((p) => {
    const entryPrice = asNumber(p.entry_price_usd)!;
    const nowPrice = asNumber(p.last_price_usd);
    const qtyOpen = asNumber(p.qty_open) ?? 0;
    const cost = asNumber(p.cost_usd)!;
    const proceeds = asNumber(p.proceeds_usd) ?? 0;
    const open = p.status === "open";
    const openValue = open && nowPrice != null ? qtyOpen * nowPrice : 0;
    const peak = asNumber(p.peak_price_usd) ?? entryPrice;
    const targetX = asNumber(p.target_x)!;
    const tp1Done = p.tp1_done === true;
    const tp2Done = p.tp2_done === true;
    const stopX = stopPrice({ entryPrice, peakPrice: peak, tp1Done }) / entryPrice;
    const next = !open ? "" : !tp1Done ? `TP1 ${KEELO.tp1X}x (sell 40%)` : !tp2Done ? `TP2 ${tp2For(targetX)}x (sell 25%)` : `target ${targetX}x (sell rest)`;
    const pnl = proceeds + openValue - cost;
    return {
      id: Number(p.id), mint: String(p.mint), symbol: String(p.symbol ?? String(p.mint).slice(0, 5)), tier: String(p.tier), reason: String(p.entry_reason),
      status: String(p.status), closeReason: (p.close_reason as string) ?? null, openedAt: ms(p.opened_at) ?? 0, closedAt: ms(p.closed_at),
      cost, proceeds, qtyOpen, entryPrice, entryMcap: asNumber(p.entry_mcap_usd), nowMcap: asNumber(p.last_mcap_usd), nowPrice, priceAt: ms(p.last_price_at),
      peakX: peak / entryPrice, nowX: nowPrice != null ? nowPrice / entryPrice : null, openValue, pnl, pnlPct: (pnl / cost) * 100,
      targetX, tp1Done, tp2Done, next, stopX,
    };
  });
  const trades: KeeloTrade[] = asRows<Record<string, unknown>>(trR).map((t) => ({
    at: ms(t.at) ?? 0, mint: String(t.mint), symbol: String(t.symbol ?? String(t.mint).slice(0, 5)), side: String(t.side), kind: String(t.kind),
    usd: asNumber(t.usd) ?? 0, mcap: asNumber(t.mcap_usd), x: asNumber(t.x), reason: (t.reason as string) ?? null,
  }));
  const wl: KeeloWatch[] = asRows<Record<string, unknown>>(wR).map((w) => {
    const f = asJson<Record<string, unknown>>(w.facts) ?? {};
    return {
      mint: String(w.mint), symbol: String(w.tsym ?? f.symbol ?? String(w.mint).slice(0, 5)), status: String(w.status), tier: String(w.tier), reason: String(w.reason),
      created: ms(w.created_at) ?? 0, expires: ms(w.expires_at), refMcap: asNumber(w.ref_mcap_usd), nowMcap: asNumber(w.last_mcap_usd) ?? asNumber(w.now_mcap),
      closeReason: (w.close_reason as string) ?? null,
    };
  });
  const sums = asRows<Record<string, unknown>>(await db.execute(sql`SELECT COALESCE(sum(CASE WHEN side='sell' THEN usd ELSE -usd END),0) AS net FROM keelo_trades`))[0];
  const cash = KEELO.bankroll + (asNumber(sums?.net) ?? 0);
  const open = positions.filter((p) => p.status === "open");
  const closed = positions.filter((p) => p.status !== "open");
  const openValue = open.reduce((a, p) => a + p.openValue, 0);
  const equity = cash + openValue;
  const wins = positions.filter((p) => p.peakX >= 2).length;
  const resolved = positions.filter((p) => p.peakX >= 2 || p.status !== "open" || (p.nowX != null && p.nowX <= WIN_RATE_LOSS_X)).length;
  const hit2x = positions.filter((p) => p.peakX >= 2).length;
  const r = asRows<Record<string, unknown>>(runR)[0];
  return {
    bankroll: KEELO.bankroll, cash, openValue, equity, pnl: equity - KEELO.bankroll, realized: closed.reduce((a, p) => a + p.pnl, 0),
    positions, open, closed, trades, watching: wl.filter((w) => w.status === "watching"), recent: wl.filter((w) => w.status !== "watching"),
    winRate: resolved ? (wins / resolved) * 100 : null, wins, hit2x, total: positions.length,
    lastRun: r ? { at: ms(r.started_at) ?? 0, summary: asJson<Record<string, unknown>>(r.summary) ?? {}, error: (r.error as string) ?? null } : null,
  };
}
