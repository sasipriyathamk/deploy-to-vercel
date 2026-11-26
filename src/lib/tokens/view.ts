/**
 * Client-safe row shape + filter/sort logic for the main token table and the lookup card.
 * Pure functions only (no DB), so the same rules run in the browser and in tests.
 */
import type { GmgnMetrics } from "@/lib/gmgn/scores";
import type { LifePublic } from "@/lib/logic/lifecycle";
import { mcapBand, type McapBand } from "@/lib/market-bands";

export { LATE_MCAP_USD, CONVICTION_MIN_MCAP_USD, MAX_MCAP_USD, MCAP_BANDS, mcapBand, type McapBand } from "@/lib/market-bands";

export type LockInfo = {
  lockedAt: string | null;
  entryConfidence: number;
  minConfidence: number | null;
  entryPriceUsd: number | null;
  entryMcapUsd: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  entrySafety: number | null;
  entryMomentum: number | null;
  entryFlow: number | null;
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
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  gainPct: number | null;
  peakGainPct: number | null;
  /** Percent below peak MC, 0 = at peak. Always >= 0. */
  drawdownPct: number | null;
  late: boolean;
  conviction: boolean;
  launchpad: string | null;
  gmgn: Partial<GmgnMetrics> | null;
  lock: LockInfo | null;
  /** "Sandwich" when handed off from the wallet-follow survivors. */
  sourceLabel?: string | null;
  lifecycle?: LifePublic | null;
};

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
] as const;
export type LabelKey = (typeof LABEL_KEYS)[number];
export const GOOD_LABELS: LabelKey[] = ["locked", "sm", "kol", "renounced", "sandwich"];
export const BAND_LABELS: LabelKey[] = ["late", "conviction"];
export const BAD_LABELS: LabelKey[] = ["rug", "bot", "honeypot", "dev", "top10", "serial", "mintOpen"];
export const LABEL_TEXT: Record<LabelKey, string> = {
  locked: "Conf80 locked", sm: "Smart money", kol: "KOL", renounced: "Mint+Freeze ✓",
  late: "Late $200k–$500k", conviction: "Conviction $500k–$50M",
  rug: "Rug", bot: "Bundler/bot", honeypot: "Honeypot", dev: "Dev/insider", top10: "Top10 >35%",
  serial: "Serial dev", mintOpen: "Mint/freeze open", sandwich: "Sandwich (wallet-follow)",
};

/** Same thresholds as tagsFor(), as filterable keys. */
export function labelsOf(r: TokenRow): Set<LabelKey> {
  const s = new Set<LabelKey>();
  const m = r.gmgn;
  if (r.lock) s.add("locked");
  if (r.late) s.add("late");
  if (r.conviction) s.add("conviction");
  if (r.sourceLabel === "Sandwich") s.add("sandwich");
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
};

export const DEFAULT_FILTERS: Filters = {
  query: "",
  mc: { min: null, max: null },
  drawdown: { min: null, max: null },
  confidence: { min: null, max: null },
  band: null,
  status: "all",
  only: ["locked"],
  hide: [],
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
    return true;
  });
}

export type SortKey =
  | "confidence" | "confDelta" | "mcap" | "entryMcap" | "price" | "liq" | "holders" | "age"
  | "safety" | "momentum" | "flow" | "gain" | "peak" | "drawdown" | "lockGain" | "lockPeak" | "lockedAt";

export const SORT_LABEL: Record<SortKey, string> = {
  confidence: "Confidence", confDelta: "Conf change", mcap: "MC now", entryMcap: "MC at entry", price: "Price",
  liq: "Liquidity", holders: "Holders", age: "Age (newest)", safety: "Safety", momentum: "Momentum", flow: "Flow",
  gain: "Gain now", peak: "Peak gain", drawdown: "Drawdown", lockGain: "Gain since lock", lockPeak: "Peak since lock",
  lockedAt: "Lock time",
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
