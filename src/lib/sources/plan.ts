/**
 * CRY-59 extra token sources: pure parsing + selection (no network, no DB) so the rules are testable.
 *
 * Sources (Solana only, all free on our current keys):
 *   gmgn_trending  GMGN /v1/market/rank interval 5m by volume (top 50)
 *   gmgn_smart     GMGN /v1/market/token_signal type 12 (smart money buy)
 *   gmgn_kol       GMGN /v1/market/token_signal type 20 (KOL buy)
 *   dex_trending   GMGN /v1/market/token_signal type 4 (DexScreener trending bar; DexScreener has no public trending API)
 *   dex_boost      DexScreener /token-boosts/latest/v1 + /token-boosts/top/v1 (paid boosts)
 *   dex_paid       DexScreener /token-profiles/latest/v1 + /ads/latest/v1 (paid profile / ad)
 *
 * A source only brings a mint INTO Keel. From there the token runs the exact same pipeline as a wallet token
 * (enrich_t0 -> t5/t15/t60 -> conf -> Conf80 lock -> Intel), same $11K floor, same lock conf >= 85, same alerts.
 * Multi Intel still needs 2+ tracked wallets, so a source-only token can reach Keel Intel only through the lock path.
 */
import { CONF80_MIN_MCAP_USD } from "@/lib/market-bands";
import { INTEL_MAX_MCAP_USD } from "@/lib/intel/gate";

export { SOURCE_LABELS, SOURCE_TEXT, isSourceLabel, type SourceLabel } from "@/lib/sources/labels";
import type { SourceLabel } from "@/lib/sources/labels";

export const SOURCES_CFG = {
  everyMin: 10,
  maxNewPerRun: 10,
  maxNewPerDay: 150,
  /** Prefilter before any enrichment: dead (< $11K) or no liquidity never enters; above the Intel cap it could only ever be log-only. */
  minMcapUsd: CONF80_MIN_MCAP_USD,
  maxMcapUsd: INTEL_MAX_MCAP_USD,
  minLiqUsd: 1_000,
  /** Keel's pipeline is built for young tokens; a months-old boosted coin only burns budget. */
  maxAgeHours: 72,
  /** Leave this many GMGN calls/hour for scoring and enrichment: skip GMGN source pulls when the last hour already used more. */
  gmgnMaxUsedPerHour: 120,
  /** If this many conf >= 70 tokens still wait for their first GMGN fetch, only GMGN-sourced mints (which arrive pre-scored) are added. */
  gmgnBacklogThrottle: 40,
  /** If the job queue is this deep, add nothing this run. */
  maxPendingJobs: 150,
};
export type SourcesCfg = typeof SOURCES_CFG;

/** Priority when the per-run cap bites: smart/KOL signals first, plain paid placement last. */
const PRIORITY: Record<SourceLabel, number> = { gmgn_smart: 0, gmgn_kol: 1, dex_trending: 2, gmgn_trending: 3, dex_boost: 4, dex_paid: 5 };

export type Candidate = {
  mint: string;
  sources: SourceLabel[];
  mcapUsd: number | null;
  liqUsd: number | null;
  /** Token creation, epoch ms. */
  createdAt: number | null;
  /** Raw GMGN row (rank shape) when a GMGN source listed it: used to pre-seed tokens.gmgn so it does not join the enrichment backlog. */
  gmgnRow: Record<string, unknown> | null;
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Solana base58 mint, 32-44 chars. */
export const isSolMint = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
/** GMGN timestamps are seconds; normalise to ms. */
const tsMs = (v: unknown): number | null => {
  const n = num(v);
  if (n == null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
};

/** Unwrap GMGN {code,data:{code,data}} envelopes the same way gmgnGet does. */
export function unwrapGmgn(body: unknown): unknown {
  let cur: unknown = body;
  for (let i = 0; i < 3; i += 1) {
    const o = obj(cur);
    if ("data" in o && (o.code === undefined || o.code === 0 || o.code === "0")) cur = o.data;
    else break;
  }
  return cur;
}

export function parseGmgnRank(body: unknown): Candidate[] {
  const data = obj(unwrapGmgn(body));
  const rows = Array.isArray(data.rank) ? (data.rank as unknown[]) : Array.isArray(body) ? (body as unknown[]) : [];
  const out: Candidate[] = [];
  for (const raw of rows) {
    const r = obj(raw);
    if (!isSolMint(r.address)) continue;
    out.push({
      mint: r.address,
      sources: ["gmgn_trending"],
      mcapUsd: num(r.market_cap),
      liqUsd: num(r.liquidity),
      createdAt: tsMs(r.creation_timestamp) ?? tsMs(r.open_timestamp),
      gmgnRow: r,
    });
  }
  return out;
}

const SIGNAL_LABEL: Record<number, SourceLabel> = { 12: "gmgn_smart", 20: "gmgn_kol", 4: "dex_trending" };
export const SIGNAL_TYPES = Object.keys(SIGNAL_LABEL).map(Number);

/** token_signal row -> rank-shaped row so metricsFromRank() can read it. */
export function signalToRankRow(sig: Record<string, unknown>): Record<string, unknown> {
  const d = obj(sig.data);
  const cur = obj(sig.cur_data);
  const mcap = num(d.usd_market_cap) ?? num(d.market_cap) ?? num(sig.market_cap);
  const supply = num(d.total_supply);
  return {
    ...d,
    address: sig.token_address ?? d.address,
    market_cap: mcap,
    price: mcap != null && supply ? mcap / supply : null,
    liquidity: num(d.liquidity) ?? num(cur.liquidity),
    holder_count: num(d.holder_count) ?? num(cur.holder_count),
    volume: num(d.volume_1h),
    buys: num(d.buys_1h),
    sells: num(d.sells_1h),
    swaps: num(d.swaps_1h),
    bundler_rate: num(d.bundler_trader_amount_rate),
    creation_timestamp: d.created_timestamp ?? d.creation_timestamp,
    twitter_username: d.twitter_username ?? d.twitter_handle ?? d.twitter,
  };
}

export function parseGmgnSignals(body: unknown): Candidate[] {
  const data = unwrapGmgn(body);
  // One group -> flat array; several groups -> array of arrays (or {list}). Flatten everything.
  const flat: unknown[] = [];
  const walk = (v: unknown, depth = 0) => {
    if (depth > 3) return;
    if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if ("token_address" in o || "signal_type" in o) flat.push(o);
      else for (const k of ["list", "signals", "data"]) if (k in o) walk(o[k], depth + 1);
    }
  };
  walk(data);
  const out: Candidate[] = [];
  for (const raw of flat) {
    const s = obj(raw);
    const label = SIGNAL_LABEL[num(s.signal_type) ?? -1];
    const row = signalToRankRow(s);
    if (!label || !isSolMint(row.address)) continue;
    const d = obj(s.data);
    if (typeof d.chain === "string" && d.chain !== "sol") continue;
    out.push({ mint: row.address as string, sources: [label], mcapUsd: num(row.market_cap), liqUsd: num(row.liquidity), createdAt: tsMs(row.creation_timestamp), gmgnRow: row });
  }
  return out;
}

/** DexScreener boosts / profiles / ads: arrays of {chainId, tokenAddress}. No MC here; it comes from the batch prefilter. */
export function parseDexList(body: unknown, label: SourceLabel): Candidate[] {
  if (!Array.isArray(body)) return [];
  const out: Candidate[] = [];
  for (const raw of body) {
    const r = obj(raw);
    if (r.chainId !== "solana" || !isSolMint(r.tokenAddress)) continue;
    out.push({ mint: r.tokenAddress, sources: [label], mcapUsd: null, liqUsd: null, createdAt: null, gmgnRow: null });
  }
  return out;
}

/** Merge duplicates across sources: union of labels, first known MC/liq/age, the GMGN row with the most fields. */
export function mergeCandidates(lists: Candidate[][]): Candidate[] {
  const by = new Map<string, Candidate>();
  for (const list of lists) {
    for (const c of list) {
      const cur = by.get(c.mint);
      if (!cur) { by.set(c.mint, { ...c, sources: [...c.sources] }); continue; }
      for (const s of c.sources) if (!cur.sources.includes(s)) cur.sources.push(s);
      cur.mcapUsd ??= c.mcapUsd;
      cur.liqUsd ??= c.liqUsd;
      cur.createdAt ??= c.createdAt;
      if (!cur.gmgnRow || (c.gmgnRow && Object.keys(c.gmgnRow).length > Object.keys(cur.gmgnRow).length)) cur.gmgnRow = c.gmgnRow ?? cur.gmgnRow;
    }
  }
  for (const c of by.values()) c.sources.sort((a, b) => PRIORITY[a] - PRIORITY[b]);
  return [...by.values()];
}

export type SkipReason = "no_mc" | "dead_mc" | "above_cap" | "no_liq" | "too_old";

/** Cheap prefilter BEFORE enrichment. Unknown MC is a skip: we never spend GMGN/Helius on a token we could not even price. */
export function prefilter(c: Pick<Candidate, "mcapUsd" | "liqUsd" | "createdAt">, now = Date.now(), cfg: SourcesCfg = SOURCES_CFG): SkipReason | null {
  if (c.mcapUsd == null || !(c.mcapUsd > 0)) return "no_mc";
  if (c.mcapUsd < cfg.minMcapUsd) return "dead_mc";
  if (c.mcapUsd > cfg.maxMcapUsd) return "above_cap";
  if (c.liqUsd == null || !(c.liqUsd >= cfg.minLiqUsd)) return "no_liq";
  if (c.createdAt != null && now - c.createdAt > cfg.maxAgeHours * 3_600_000) return "too_old";
  return null;
}

/** Order new (not yet in Keel) candidates: best source first, then pre-scored (GMGN row) first, then lower MC. */
export function rankNew(cands: Candidate[]): Candidate[] {
  return [...cands].sort((a, b) =>
    PRIORITY[a.sources[0]] - PRIORITY[b.sources[0]]
    || b.sources.length - a.sources.length
    || Number(Boolean(b.gmgnRow)) - Number(Boolean(a.gmgnRow))
    || (a.mcapUsd ?? Infinity) - (b.mcapUsd ?? Infinity));
}

/** How many new mints this run may insert. */
export function allowance(insertedToday: number, cfg: Pick<SourcesCfg, "maxNewPerRun" | "maxNewPerDay"> = SOURCES_CFG): number {
  return Math.max(0, Math.min(cfg.maxNewPerRun, cfg.maxNewPerDay - insertedToday));
}
