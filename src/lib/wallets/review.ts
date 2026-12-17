/**
 * Wallet review: which tokens each tracked wallet pulled into Keel, and how those tokens did.
 * Read-only. Shows token outcomes only; never scores a wallet on whether it sold or held, never flags or removes anything.
 *
 * A wallet "pulled" a token when it made a real buy of it (raw_events side = 'buy', no error). "First" = it was the
 * wallet that brought the token into Keel (tokens.sniper_wallet).
 * Reference MC = the frozen Keel Intel entry MC, else the token's first-seen MC (then the first wallet buy MC).
 * Peak = Intel peak since entry for Intel tokens, else the token's ATH MC since first seen. Now = the newer of the
 * Intel live MC and the pipeline MC. Rugged = now under 0.5x of the reference, or the pool is drained (liq < $500).
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { attachSocials } from "@/lib/socials/store";
import { isLogOnly } from "@/lib/intel/gate";
import { createAsyncCache } from "@/lib/logic/async-cache";

export type ReviewWindow = "24h" | "7d" | "all";
export const WINDOWS: ReviewWindow[] = ["24h", "7d", "all"];
export const windowOf = (v: unknown): ReviewWindow => (v === "24h" || v === "7d" || v === "all" ? v : "7d");
const WINDOW_MS: Record<ReviewWindow, number | null> = { "24h": 86_400_000, "7d": 7 * 86_400_000, all: null };
export const RUG_X = 0.5;
const DEAD_LIQ = 500;

export type PulledToken = {
  wallet: string; mint: string; symbol: string; boughtAt: number; first: boolean;
  path: "lock" | "intel" | "multi" | "keel"; conf: number | null; intel: boolean; logOnly: boolean; locked: boolean; multi: number;
  refMcap: number | null; refKind: "intel" | "first_seen" | "buy" | null; peakX: number | null; nowX: number | null; nowMcap: number | null; rug: boolean;
  keelo: { pnl: number; status: string; cost: number } | null;
  paid?: boolean; cto?: boolean; x?: string | null;
};

export type WalletSummary = {
  address: string; label: string; enabled: boolean; tokens: number; first: number; intel: number; locks: number; multi: number;
  hit2x: number; hit5x: number; rugged: number; scored: number; medPeakX: number | null; medNowX: number | null; keeloPnl: number; keeloTrades: number; lastBuyAt: number | null;
};

const median = (v: number[]): number | null => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Pure: one token row from the joined SQL row. Exported for tests. */
export function tokenFromRow(r: Record<string, unknown>): PulledToken {
  const intelMc = asNumber(r.intel_mcap);
  const intel = r.intel_at != null;
  const firstMc = asNumber(r.first_seen_mcap_usd);
  const buyMc = asNumber(r.sniper_buy_mcap_usd);
  const ref = intel && intelMc ? intelMc : firstMc ?? buyMc;
  const refKind = intel && intelMc ? "intel" : firstMc != null ? "first_seen" : buyMc != null ? "buy" : null;
  const liveAt = asDate(r.live_at)?.getTime() ?? 0;
  const tokAt = asDate(r.price_at)?.getTime() ?? 0;
  const liveMc = asNumber(r.live_mcap);
  const tokMc = asNumber(r.last_mcap_usd);
  const nowMc = liveMc != null && liveAt >= tokAt ? liveMc : tokMc ?? liveMc;
  const liq = liveMc != null && liveAt >= tokAt ? asNumber(r.live_liq) ?? asNumber(r.last_liq_usd) : asNumber(r.last_liq_usd);
  const peakMc = intel ? asNumber(r.intel_peak) : asNumber(r.ath_mcap_usd);
  const ok = ref != null && ref > 0;
  const nowX = ok && nowMc != null ? nowMc / ref! : null;
  const peakX = ok ? Math.max(1, (peakMc ?? 0) / ref!, nowX ?? 0) : null;
  const dead = liq != null && liq < DEAD_LIQ;
  const locked = r.locked_at != null;
  const multi = asNumber(r.wallet_count) ?? 0;
  const path = intel ? (r.entry_source === "lock" ? "lock" : "intel") : locked ? "lock" : multi >= 2 ? "multi" : "keel";
  const cost = asNumber(r.k_cost);
  return {
    wallet: String(r.wallet), mint: String(r.mint), symbol: String(r.symbol ?? String(r.mint).slice(0, 5)), boughtAt: asDate(r.bought_at)?.getTime() ?? 0,
    first: r.sniper_wallet === r.wallet, path: path as PulledToken["path"], conf: asNumber(r.confidence), intel, logOnly: intel && isLogOnly(intelMc), locked, multi,
    refMcap: ok ? ref : null, refKind: ok ? (refKind as PulledToken["refKind"]) : null, peakX, nowX, nowMcap: nowMc,
    rug: ok && (dead || (nowX != null && nowX < RUG_X)),
    keelo: cost != null ? { cost, status: String(r.k_status), pnl: (asNumber(r.k_proceeds) ?? 0) + (r.k_status === "open" ? (asNumber(r.k_qty) ?? 0) * (asNumber(r.k_px) ?? 0) : 0) - cost } : null,
  };
}

export function summarize(wallets: { address: string; label: string; enabled: boolean }[], tokens: PulledToken[]): WalletSummary[] {
  const by = new Map<string, PulledToken[]>();
  for (const t of tokens) (by.get(t.wallet) ?? by.set(t.wallet, []).get(t.wallet)!).push(t);
  return wallets.map((w) => {
    const ts = by.get(w.address) ?? [];
    const scored = ts.filter((t) => t.peakX != null);
    return {
      address: w.address, label: w.label, enabled: w.enabled, tokens: ts.length, first: ts.filter((t) => t.first).length,
      intel: ts.filter((t) => t.intel && !t.logOnly).length, locks: ts.filter((t) => t.locked).length, multi: ts.filter((t) => t.multi >= 2).length,
      hit2x: scored.filter((t) => t.peakX! >= 2).length, hit5x: scored.filter((t) => t.peakX! >= 5).length, rugged: ts.filter((t) => t.rug).length, scored: scored.length,
      medPeakX: median(scored.map((t) => t.peakX!)), medNowX: median(scored.filter((t) => t.nowX != null).map((t) => t.nowX!)),
      keeloPnl: ts.reduce((a, t) => a + (t.keelo?.pnl ?? 0), 0), keeloTrades: ts.filter((t) => t.keelo).length,
      lastBuyAt: ts.length ? Math.max(...ts.map((t) => t.boughtAt)) : null,
    };
  });
}

// Isolate results by database handle (including embedded/test databases). A small LRU
// bounds per-wallet history retention, and concurrent requests share one DB query.
const caches = new WeakMap<AppDb, ReturnType<typeof createAsyncCache<string, PulledToken[]>>>();
function cached(db: AppDb, key: string, load: () => Promise<PulledToken[]>): Promise<PulledToken[]> {
  let cache = caches.get(db);
  if (!cache) {
    cache = createAsyncCache<string, PulledToken[]>(60_000, 32);
    caches.set(db, cache);
  }
  return cache(key, load);
}

/** One query: first real buy per (tracked wallet, token) in the window, joined with outcomes. ~2K rows max today. */
async function pulled(db: AppDb, win: ReviewWindow, wallet?: string): Promise<PulledToken[]> {
  const ms = WINDOW_MS[win];
  const since = ms ? new Date(Date.now() - ms) : null;
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    WITH b AS (
      SELECT r.wallet, r.mint, min(COALESCE(r.block_time, r.ingested_at)) AS bought_at
      FROM raw_events r JOIN wallets w ON w.address = r.wallet
      WHERE r.side = 'buy' AND NOT COALESCE(r.err, false) AND r.mint IS NOT NULL
        ${wallet ? sql`AND r.wallet = ${wallet}` : sql``}
      GROUP BY r.wallet, r.mint
    )
    SELECT b.wallet, b.mint, b.bought_at, t.symbol, t.sniper_wallet, t.confidence, t.first_seen_mcap_usd, t.sniper_buy_mcap_usd,
      t.ath_mcap_usd, t.last_mcap_usd, t.last_liq_usd, t.price_at,
      e.entry_at AS intel_at, e.entry_mcap_usd AS intel_mcap, e.entry_source,
      l.mcap_usd AS live_mcap, l.liq_usd AS live_liq, l.price_at AS live_at, l.peak_mcap_usd AS intel_peak,
      c.locked_at, m.wallet_count,
      k.cost_usd AS k_cost, k.proceeds_usd AS k_proceeds, k.qty_open AS k_qty, k.last_price_usd AS k_px, k.status AS k_status
    FROM b
    JOIN tokens t ON t.mint = b.mint
    LEFT JOIN intel_entries e ON e.mint = b.mint AND e.excluded_at IS NULL
    LEFT JOIN intel_live l ON l.mint = b.mint
    LEFT JOIN conf80_locks c ON c.mint = b.mint
    LEFT JOIN multi_intel m ON m.mint = b.mint
    LEFT JOIN keelo_positions k ON k.mint = b.mint
    WHERE COALESCE((SELECT v.mc FROM (VALUES (t.last_mcap_usd, GREATEST(t.price_at, t.last_checked_at)), (c.cur_mcap_usd, c.last_updated_at), (l.mcap_usd, l.price_at)) v(mc, at) WHERE v.mc > 0 ORDER BY v.at DESC NULLS LAST LIMIT 1), 5000) >= 5000
    ${since ? sql`AND b.bought_at >= ${since}` : sql``}
    ORDER BY b.bought_at DESC`));
  return rows.map(tokenFromRow);
}

export async function walletReview(db: AppDb, win: ReviewWindow): Promise<{ window: ReviewWindow; wallets: WalletSummary[]; asOf: number }> {
  // Token outcomes are cached 60s; the wallet list (label, on/off) is always read fresh.
  const [ws, toks] = await Promise.all([
    db.execute(sql`SELECT address, label, enabled FROM wallets ORDER BY created_at`),
    cached(db, `all:${win}`, () => pulled(db, win)),
  ]);
  const list = asRows<Record<string, unknown>>(ws).map((w) => ({ address: String(w.address), label: String(w.label ?? String(w.address).slice(0, 4)), enabled: w.enabled === true }));
  return { window: win, wallets: summarize(list, toks), asOf: Date.now() };
}

export const TOKEN_SORTS = ["time", "symbol", "route", "conf", "ref", "peak", "now", "rug", "keelo", "notes"] as const;
export type TokenSort = (typeof TOKEN_SORTS)[number];
export const tokenSortOf = (v: unknown): TokenSort => (TOKEN_SORTS as readonly string[]).includes(String(v)) ? (v as TokenSort) : "time";
const ROUTE_RANK: Record<PulledToken["path"], number> = { keel: 0, multi: 1, lock: 2, intel: 3 };

/** Pure, stable sort; missing values always last whichever direction. Exported for tests. */
export function sortTokens(list: PulledToken[], key: TokenSort, dir: "asc" | "desc", notes?: Map<string, number>): PulledToken[] {
  const val = (t: PulledToken): number | string | null => {
    switch (key) {
      case "time": return t.boughtAt;
      case "symbol": return t.symbol.toLowerCase();
      case "route": return ROUTE_RANK[t.path];
      case "conf": return t.conf;
      case "ref": return t.refMcap;
      case "peak": return t.peakX;
      case "now": return t.nowX;
      case "rug": return t.rug ? 1 : 0;
      case "keelo": return t.keelo ? t.keelo.pnl : null;
      case "notes": return notes?.get(t.mint) ?? 0;
    }
  };
  const m = dir === "asc" ? 1 : -1;
  return list.map((t, i) => ({ t, i, v: val(t) })).sort((a, b) => {
    if (a.v == null && b.v == null) return a.i - b.i;
    if (a.v == null) return 1;
    if (b.v == null) return -1;
    const c = typeof a.v === "string" ? a.v.localeCompare(String(b.v)) : (a.v as number) - (b.v as number);
    return c !== 0 ? c * m : a.i - b.i;
  }).map((x) => x.t);
}

export async function walletTokens(db: AppDb, wallet: string, win: ReviewWindow, page = 0, pageSize = 50, sort: TokenSort = "time", dir: "asc" | "desc" = "desc") {
  const all = await cached(db, `w:${wallet}:${win}`, () => pulled(db, win, wallet));
  let notes: Map<string, number> | undefined;
  if (sort === "notes") {
    const { noteCounts } = await import("@/lib/notes");
    const c = await noteCounts(db, "token", all.map((t) => t.mint));
    notes = new Map([...c].map(([k, v]) => [k, v.n]));
  }
  const sorted = sortTokens(all, sort, dir, notes);
  const pageTokens = sorted.slice(page * pageSize, (page + 1) * pageSize);
  return { total: all.length, page, pageSize, sort, dir, tokens: await attachSocials(db, pageTokens) };
}
