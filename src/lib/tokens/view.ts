import type { ConfidenceEntry } from "@/lib/tokens/confidence-entry";
import type { SourceLabel } from "@/lib/sources/labels";
/**
 * Client-safe row shape + filter/sort logic for the main token table and the lookup card.
 * Pure functions only (no DB), so the same rules run in the browser and in tests.
 */
import type { APlusEvaluation } from "@/lib/logic/a-plus-catalyst";
import type { GmgnMetrics } from "@/lib/gmgn/scores";
import { isBelowDeadMc, type LifePublic } from "@/lib/logic/lifecycle";
import { winRateOutcome } from "@/lib/intel/stats";
import { mcapBand, type McapBand } from "@/lib/market-bands";

export { LATE_MCAP_USD, CONVICTION_MIN_MCAP_USD, MAX_MCAP_USD, MCAP_BANDS, mcapBand, type McapBand } from "@/lib/market-bands";

export type LockInfo = {
  lockedAt: string | null;
  peakAt?: string | null;
  entryConfidence: number;
  minConfidence: number | null;
  entryPriceUsd: number | null;
  entryMcapUsd: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  entrySafety: number | null;
  entryMomentum: number | null;
  entryFlow: number | null;
  /** Re-lock of a mint locked before: excluded from the overview stats. */
  relock?: boolean;
  /** A+ at the lock (null = not evaluated yet). */
  aPlusAtLock?: boolean | null;
};

export type TokenRow = {
  mint: string;
  symbol: string | null;
  name: string | null;
  imageUrl: string | null;
  status: string;
  createdAt: string | null;
  priceUsd: number | null;
  mcapUsd: number | null;
  entryMcapUsd: number | null;
  liqUsd: number | null;
  volH1: number | null;
  holders: number | null;
  confidence: number | null;
  /** Confidence now minus the reading ~1h ago (null when no history). */
  confDelta: number | null;
  confidenceEntry?: ConfidenceEntry | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  /** Percent below peak MC, 0 = at peak. Always >= 0. */
  drawdownPct: number | null;
  /** Peak MC since entry (OHLCV high based), and when the price was last observed (epoch ms). */
  peakMcapUsd?: number | null;
  priceAt?: number | null;
  late: boolean;
  conviction: boolean;
  launchpad: string | null;
  gmgn: Partial<GmgnMetrics> | null;
  lock: LockInfo | null;
  /** "Sandwich" when handed off from the wallet-follow survivors. */
  sourceLabel?: string | null;
  /** CRY-59: extra source that first brought the token into Keel (null = a tracked wallet), and every source that listed it. */
  discoveredBy?: SourceLabel | null;
  sources?: SourceLabel[];
  lifecycle?: LifePublic | null;
  /** first_alert_at, when a token was first flagged — not a lock. */
  alertedAt?: string | null;
  /** Latest A+ Catalyst evaluation from current market data. */
  aPlus?: APlusEvaluation | null;
  /** Conf80 "ready, waiting for $11K": passes every other lock check; locks once MC >= $11K. */
  ready?: Conf80Ready | null;
  /** Multi Intel: 2+ distinct tracked wallets bought this token (sells ignored). Label + priority only, not a gate. */
  multi?: MultiIntelView | null;
};

export type MultiIntelView = {
  wallets: number;
  labels: string[];
  detail: { label: string; firstBuyAt: string | null }[];
  reachedAt: string;
  lastBuyAt: string | null;
};

export type Conf80Ready = { readyAt: string; reason: string; mcapUsd: number | null; passing: boolean };

export type GateRow = { key: string; label: string; kind: "hard" | "promote" | "signal" | "lock"; pass: boolean | null; detail: string };

export type LookupResponse = {
  mint: string;
  source: "db" | "live";
  cached: boolean;
  observedAt: string;
  row: TokenRow;
  gates: GateRow[];
  reasons: string[];
  notes: string[];
};

/** Drawdown from peak as a positive percent. */
export function drawdownFrom(cur: number | null | undefined, peak: number | null | undefined): number | null {
  if (cur == null || peak == null || !(peak > 0) || !(cur >= 0)) return null;
  const top = Math.max(peak, cur);
  return Math.max(0, (1 - cur / top) * 100);
}

export const LABEL_KEYS = [
  "locked", "sm", "kol", "renounced",
  "late", "conviction", "rug", "bot", "honeypot", "dev", "top10", "serial", "mintOpen", "sandwich",
  "src_wallet", "src_any", "src_gmgn_smart", "src_gmgn_kol", "src_dex_trending", "src_gmgn_trending", "src_dex_boost", "src_dex_paid",
] as const;
export type LabelKey = (typeof LABEL_KEYS)[number];
export const GOOD_LABELS: LabelKey[] = ["locked", "sm", "kol", "renounced", "sandwich"];
export const BAND_LABELS: LabelKey[] = ["late", "conviction"];
/** CRY-59 discovery source filters (neutral: click cycles only / hide / off). */
export const SOURCE_FILTER_LABELS: LabelKey[] = ["src_wallet", "src_any", "src_gmgn_smart", "src_gmgn_kol", "src_dex_trending", "src_gmgn_trending", "src_dex_boost", "src_dex_paid"];
export const BAD_LABELS: LabelKey[] = ["rug", "bot", "honeypot", "dev", "top10", "serial", "mintOpen"];
export const LABEL_TEXT: Record<LabelKey, string> = {
  locked: "Conf80 locked", sm: "Smart money", kol: "KOL", renounced: "Mint+Freeze ✓",
  late: "Late $200k–$500k", conviction: "Conviction $500k–$50M",
  rug: "Rug", bot: "Bundler/bot", honeypot: "Honeypot", dev: "Dev/insider", top10: "Top10 >35%",
  serial: "Serial dev", mintOpen: "Mint/freeze open", sandwich: "Sandwich (wallet-follow)",
  src_wallet: "Src: wallet", src_any: "Src: any extra", src_gmgn_smart: "Src: GMGN smart", src_gmgn_kol: "Src: GMGN KOL",
  src_dex_trending: "Src: Dex trending", src_gmgn_trending: "Src: GMGN trending", src_dex_boost: "Src: Dex boost", src_dex_paid: "Src: Dex paid",
};

/** Same thresholds as tagsFor(), as filterable keys. */
export function labelsOf(r: TokenRow): Set<LabelKey> {
  const s = new Set<LabelKey>();
  const m = r.gmgn;
  if (r.lock) s.add("locked");
  if (r.late) s.add("late");
  if (r.conviction) s.add("conviction");
  if (r.sourceLabel === "Sandwich") s.add("sandwich");
  if (!r.discoveredBy) s.add("src_wallet");
  if (r.sources?.length) s.add("src_any");
  for (const src of r.sources ?? []) s.add(`src_${src}` as LabelKey);
  if (!m) return s;
  if (m.smartDegen) s.add("sm");
  if (m.renowned) s.add("kol");
  if (m.mintRenounced && m.freezeRenounced) s.add("renounced");
  if (m.honeypot) s.add("honeypot");
  if (m.rugRatio != null && m.rugRatio > 0.3) s.add("rug");
  if (m.bundlerRate != null && m.bundlerRate > 0.3) s.add("bot");
  if ((m.devHoldRate != null && m.devHoldRate > 0.1) || (m.insiderRate != null && m.insiderRate > 0.1)) s.add("dev");
  if (m.top10Rate != null && m.top10Rate > 0.35) s.add("top10");
  if (m.creatorCreated != null && m.creatorCreated > 20) s.add("serial");
  if (m.mintRenounced === false || m.freezeRenounced === false) s.add("mintOpen");
  return s;
}

/** "50k", "1.2m", "$300,000" -> number. Blank -> null. Garbage -> NaN (caller shows invalid). */
export function parseAmount(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/[$,\s]/g, "");
  if (!t) return null;
  const m = /^(-?\d*\.?\d+)([kmb]?)$/.exec(t);
  if (!m) return Number.NaN;
  const mult = m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : m[2] === "b" ? 1e9 : 1;
  return Number(m[1]) * mult;
}

export type Range = { min: number | null; max: number | null };

/** Inclusive range. Empty bounds are open. min > max is treated as swapped. Null values fail any active bound. */
export function inRange(value: number | null | undefined, range: Range): boolean {
  let { min, max } = range;
  if (min != null && !Number.isFinite(min)) min = null;
  if (max != null && !Number.isFinite(max)) max = null;
  if (min == null && max == null) return true;
  if (value == null || !Number.isFinite(value)) return false;
  if (min != null && max != null && min > max) [min, max] = [max, min];
  return (min == null || value >= min) && (max == null || value <= max);
}

export type StatusFilter = "all" | "watching" | "archived" | "other";

export type LockMcBandKey = "all" | "under50" | "under80" | "under200" | "mid200" | "over500";

export const LOCK_MC_BANDS: { key: LockMcBandKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "under50", label: "<$50k" },
  { key: "under80", label: "<$80k" },
  { key: "under200", label: "<$200k" },
  { key: "mid200", label: "$200k–$500k" },
  { key: "over500", label: "$500k+" },
];

/** Entry/lock MC, falling back to current MC only when entry/lock is missing. */
export function entryLockMc(r: Pick<TokenRow, "lock" | "entryMcapUsd" | "mcapUsd">): number | null {
  const n = r.lock?.entryMcapUsd ?? r.entryMcapUsd ?? r.mcapUsd;
  return n != null && Number.isFinite(n) ? n : null;
}

export function inLockMcBand(mc: number | null | undefined, key: LockMcBandKey = "all"): boolean {
  if (key === "all") return true;
  if (mc == null || !Number.isFinite(mc)) return false;
  if (key === "under50") return mc < 50_000;
  if (key === "under80") return mc < 80_000;
  if (key === "under200") return mc < 200_000;
  if (key === "mid200") return mc >= 200_000 && mc < 500_000;
  return mc >= 500_000;
}

export type Filters = {
  query: string;
  mc: Range;
  drawdown: Range;
  confidence: Range;
  /** Exclusive market-cap band. Null = any band under the $50M cap. */
  band: McapBand | null;
  /** all = any status; other = seen/candidate/rejected (not watching or archived). */
  status: StatusFilter;
  /** Row must carry every one of these labels. */
  only: LabelKey[];
  /** Row must carry none of these labels. */
  hide: LabelKey[];
  /** Entry/lock market-cap band for Conf80 overview + list. */
  lockMc?: LockMcBandKey;
  /** Age archetype filter. */
  archetype?: ArchetypeFilter;
  /** Lifecycle stage filter. */
  stage?: StageFilter;
  /** Show only tokens that were A+ at the lock (locked view). Unlocked rows still use current A+. */
  aPlusOnly?: boolean;
  /** Multi Intel only: minimum distinct tracked wallets (2, 3, 4). null/undefined = off. */
  multiMin?: number | null;
};

export type ArchetypeFilter = "all" | "fresh" | "young" | "revival" | "unknown";
export type StageFilter = "all" | "watching" | "active" | "survived_dip" | "cooling" | "dead";

export const ARCHETYPE_FILTERS: { key: ArchetypeFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "fresh", label: "Fresh" },
  { key: "young", label: "Young" },
  { key: "revival", label: "Revival" },
  { key: "unknown", label: "Unknown" },
];

export const STAGE_FILTERS: { key: StageFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "survived_dip", label: "Survived dip" },
  { key: "cooling", label: "Cooling" },
  { key: "dead", label: "Dead" },
  { key: "watching", label: "Watching" },
];

export const DEFAULT_FILTERS: Filters = {
  query: "",
  mc: { min: null, max: null },
  drawdown: { min: null, max: null },
  confidence: { min: null, max: null },
  band: null,
  status: "all",
  only: ["locked"],
  hide: [],
  aPlusOnly: false,
};

export function rowBand(r: TokenRow): McapBand | null {
  if (r.conviction) return "conviction";
  if (r.late) return "late";
  return mcapBand(r.mcapUsd ?? r.entryMcapUsd);
}

export function filterRows(rows: TokenRow[], f: Filters): TokenRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !(r.mint.toLowerCase().includes(q) || (r.symbol ?? "").toLowerCase().includes(q) || (r.name ?? "").toLowerCase().includes(q))) return false;
    if (!inRange(r.mcapUsd, f.mc)) return false;
    if (!inRange(r.drawdownPct, f.drawdown)) return false;
    if (!inRange(r.confidence, f.confidence)) return false;
    if (f.status === "watching" && r.status !== "watching") return false;
    if (f.status === "archived" && r.status !== "archived") return false;
    if (f.status === "other" && (r.status === "watching" || r.status === "archived")) return false;
    if (f.band && rowBand(r) !== f.band) return false;
    if (f.only.length || f.hide.length) {
      const labels = labelsOf(r);
      if (f.only.some((k) => !labels.has(k))) return false;
      if (f.hide.some((k) => labels.has(k))) return false;
    }
    if (f.lockMc && f.lockMc !== "all" && !inLockMcBand(entryLockMc(r), f.lockMc)) return false;
    if (f.archetype && f.archetype !== "all" && (r.lifecycle?.archetype ?? "unknown") !== f.archetype) return false;
    if (f.stage && f.stage !== "all" && (r.lifecycle?.lifecycleStage ?? "watching") !== f.stage) return false;
    if (f.aPlusOnly && !(r.lock ? r.lock.aPlusAtLock : r.aPlus?.qualified)) return false;
    if (f.multiMin != null && (r.multi?.wallets ?? 0) < f.multiMin) return false;
    return true;
  });
}

export type SortKey =
  | "confidence" | "confDelta" | "mcap" | "entryMcap" | "price" | "liq" | "holders" | "age"
  | "safety" | "momentum" | "flow" | "gain" | "peak" | "drawdown" | "lockGain" | "lockPeak" | "lockedAt" | "multi";

export const SORT_LABEL: Record<SortKey, string> = {
  confidence: "Confidence", confDelta: "Conf change", mcap: "MC now", entryMcap: "MC at entry", price: "Price",
  liq: "Liquidity", holders: "Holders", age: "Age (newest)", safety: "Safety", momentum: "Momentum", flow: "Flow",
  gain: "Gain now", peak: "Peak gain", drawdown: "Drawdown", lockGain: "Gain since lock", lockPeak: "Peak since lock",
  lockedAt: "Lock time", multi: "Multi Intel wallets",
};

const ts = (v: string | null | undefined) => (v ? Date.parse(v) : null);
const GET: Record<SortKey, (r: TokenRow) => number | null> = {
  confidence: (r) => r.confidence,
  confDelta: (r) => r.confDelta,
  mcap: (r) => r.mcapUsd,
  entryMcap: (r) => r.entryMcapUsd,
  price: (r) => r.priceUsd,
  liq: (r) => r.liqUsd,
  holders: (r) => r.holders,
  age: (r) => ts(r.createdAt),
  safety: (r) => r.safety,
  momentum: (r) => r.momentum,
  flow: (r) => r.flow,
  gain: (r) => r.gainPct,
  peak: (r) => r.peakGainPct,
  drawdown: (r) => r.drawdownPct,
  lockGain: (r) => r.lock?.gainPct ?? null,
  lockPeak: (r) => r.lock?.peakGainPct ?? null,
  lockedAt: (r) => ts(r.lock?.lockedAt),
  multi: (r) => r.multi?.wallets ?? null,
};

/** Nulls always sort last; ties fall back to confidence desc then mint for a stable order. */
export function sortRows(rows: TokenRow[], key: SortKey, dir: "asc" | "desc"): TokenRow[] {
  const get = GET[key];
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = get(a), y = get(b);
    const xn = x == null || !Number.isFinite(x), yn = y == null || !Number.isFinite(y);
    if (xn !== yn) return xn ? 1 : -1;
    if (!xn && !yn && x !== y) return (x! - y!) * sign;
    const c = (b.confidence ?? -1) - (a.confidence ?? -1);
    return c !== 0 ? c : a.mint.localeCompare(b.mint);
  });
}


export type AlertStatus = "locked" | "alerted" | "watching";

export function alertStatusOf(r: Pick<TokenRow, "lock" | "alertedAt">): AlertStatus {
  if (r.lock) return "locked";
  if (r.alertedAt) return "alerted";
  return "watching";
}

export type ArchetypeLockStat = { key: string; label: string; locks: number; hit2x: number };

export type LockOverview = {
  /** First locks only. */
  total: number;
  relocks: number;
  active: number;
  survivedDip: number;
  cooling: number;
  dead: number;
  inProfit: number;
  inProfitPct: number;
  resolved: number;
  hit2x: number;
  hit2xPct: number;
  medianPeakPct: number | null;
  medianTimeToPeakMinutes: number | null;
  archetypes: ArchetypeLockStat[];
};

function median(values: number[]): number | null {
  const a = values.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/** Conf80-locked overview from already-loaded rows. Pure, no DB. */
export function lockOverviewOf(rows: TokenRow[]): LockOverview {
  const all = rows.filter((r) => r.lock);
  // Winrate etc. count each mint once: a re-lock (same mint locked again after a rebuild) is excluded.
  const locked = all.filter((r) => !r.lock?.relock);
  const stages = { active: 0, survived_dip: 0, cooling: 0, dead: 0 };
  const arch: Record<string, { locks: number; hit2x: number }> = {
    fresh: { locks: 0, hit2x: 0 },
    young: { locks: 0, hit2x: 0 },
    revival: { locks: 0, hit2x: 0 },
    unknown: { locks: 0, hit2x: 0 },
  };
  let inProfit = 0, hit2x = 0, resolved = 0;
  const peaks: number[] = [];
  const times: number[] = [];
  for (const r of locked) {
    const stage = r.lifecycle?.lifecycleStage;
    if (stage && stage in stages) stages[stage as keyof typeof stages] += 1;
    const key = r.lifecycle?.archetype ?? "unknown";
    const bucket = arch[key] ?? arch.unknown;
    bucket.locks += 1;
    const peakPct = r.lock?.peakGainPct;
    const gain = r.lock?.gainPct;
    const dead = r.lifecycle?.lifecycleStage === "dead" || isBelowDeadMc(r.mcapUsd);
    // 2× since entry is a sticky win (including a later rug). Still-watched tokens that
    // have not hit 2× are left out of the win-rate denominator; they become a loss only
    // once Keel stops watching them without a 2×. Peak is the after-entry lock peak, never pre-entry ATH.
    const entry = entryLockMc(r);
    const peakMc = entry != null && entry > 0 && peakPct != null && Number.isFinite(peakPct) ? entry * (1 + peakPct / 100) : null;
    const curMc = r.mcapUsd ?? (entry != null && entry > 0 && gain != null && Number.isFinite(gain) ? entry * (1 + gain / 100) : null);
    const outcome = winRateOutcome({ entry, peak: peakMc, current: curMc, stopped: dead });
    if (outcome === "win" || outcome === "loss") {
      resolved += 1;
      if (outcome === "win") inProfit += 1;
    }
    const is2x = peakPct != null && peakPct >= 100;
    if (is2x) {
      hit2x += 1;
      bucket.hit2x += 1;
    }
    if (peakPct != null && Number.isFinite(peakPct)) peaks.push(peakPct);
    const ttp = r.lock?.peakAt && r.lock.lockedAt
      ? (Date.parse(r.lock.peakAt) - Date.parse(r.lock.lockedAt)) / 60_000
      : r.lock?.peakAt === undefined ? r.lifecycle?.timeToPeakMinutes : null;
    if (ttp != null && Number.isFinite(ttp) && ttp >= 0) times.push(ttp);
  }
  const n = locked.length;
  const labels: Record<string, string> = { fresh: "Fresh", young: "Young", revival: "Revival", unknown: "Age unknown" };
  return {
    total: n,
    relocks: all.length - n,
    active: stages.active,
    survivedDip: stages.survived_dip,
    cooling: stages.cooling,
    dead: stages.dead,
    inProfit,
    resolved,
    inProfitPct: resolved ? (inProfit / resolved) * 100 : 0,
    hit2x,
    hit2xPct: n ? (hit2x / n) * 100 : 0,
    medianPeakPct: median(peaks),
    medianTimeToPeakMinutes: median(times),
    archetypes: (["fresh", "young", "revival", "unknown"] as const)
      .filter((k) => arch[k].locks > 0 || k !== "unknown")
      .map((k) => ({ key: k, label: labels[k], locks: arch[k].locks, hit2x: arch[k].hit2x })),
  };
}

export function fmtMinutes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 60) return `${Math.round(n)}m`;
  if (n < 1440) return `${(n / 60).toFixed(n >= 600 ? 0 : 1)}h`;
  return `${(n / 1440).toFixed(1)}d`;
}


export function lockMcBandCounts(rows: TokenRow[]): Record<LockMcBandKey, number> {
  // Counts match the overview: each mint once (re-locks are listed, not counted).
  const locked = rows.filter((r) => r.lock && !r.lock.relock);
  const counts = { all: locked.length, under50: 0, under80: 0, under200: 0, mid200: 0, over500: 0 };
  for (const r of locked) {
    const mc = entryLockMc(r);
    (["under50", "under80", "under200", "mid200", "over500"] as const).forEach((k) => {
      if (inLockMcBand(mc, k)) counts[k] += 1;
    });
  }
  return counts;
}

