/**
 * Lock-review filters. Outcome, confidence, and lock-entry MC combine with AND.
 * Unknown lock MC (missing, non-finite, or not positive) matches only All.
 * Summary stats use confidence + lock MC and ignore the outcome chip.
 */
import type { ConfStep, Outcome } from "@/lib/ui/data";

export type OutcomeFilter = "all" | Outcome;
export const OUTCOME_FILTERS: OutcomeFilter[] = ["all", "win", "open", "loss"];
export const OUTCOME_LABEL: Record<OutcomeFilter, string> = { all: "All", win: "Hit 2x", open: "Open", loss: "Lost" };

export type LockMcKey = "all" | "u20" | "20-50" | "50-100" | "100-250" | "250plus";
export const LOCK_MC_RANGES: { key: LockMcKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "u20", label: "< $20K" },
  { key: "20-50", label: "$20K–$50K" },
  { key: "50-100", label: "$50K–$100K" },
  { key: "100-250", label: "$100K–$250K" },
  { key: "250plus", label: "$250K+" },
];

const LOCK_MC_KEYS = new Set<string>(LOCK_MC_RANGES.map((r) => r.key));

export type ReviewSelection = { outcome: OutcomeFilter; conf: ConfStep; mc: LockMcKey };
export type ReviewFilterRow = { outcome: Outcome; lock: { conf: number; entry: number | null } | null };

export function outcomeOfParam(v: unknown): OutcomeFilter {
  return v === "win" || v === "open" || v === "loss" ? v : "all";
}

export function lockMcOf(v: unknown): LockMcKey {
  return typeof v === "string" && LOCK_MC_KEYS.has(v) ? (v as LockMcKey) : "all";
}

/** Positive finite lock entry. Anything else is unknown and only shows under All. */
export function knownLockMc(entry: number | null | undefined): number | null {
  return entry != null && Number.isFinite(entry) && entry > 0 ? entry : null;
}

/** Exclusive band for a known lock MC. Null when the entry is unknown. */
export function lockMcKeyOf(entry: number | null | undefined): Exclude<LockMcKey, "all"> | null {
  const mc = knownLockMc(entry);
  if (mc == null) return null;
  if (mc < 20_000) return "u20";
  if (mc < 50_000) return "20-50";
  if (mc < 100_000) return "50-100";
  if (mc < 250_000) return "100-250";
  return "250plus";
}

export function inLockMcRange(entry: number | null | undefined, key: LockMcKey): boolean {
  if (key === "all") return true;
  return lockMcKeyOf(entry) === key;
}

export function matchReview(row: ReviewFilterRow, sel: ReviewSelection): boolean {
  if (sel.conf && (row.lock?.conf ?? 0) < sel.conf) return false;
  if (sel.outcome !== "all" && row.outcome !== sel.outcome) return false;
  return inLockMcRange(row.lock?.entry, sel.mc);
}

/** Confidence + lock MC. The outcome chip does not change this set. */
export function matchReviewStats(row: ReviewFilterRow, sel: { conf: ConfStep; mc: LockMcKey }): boolean {
  if (sel.conf && (row.lock?.conf ?? 0) < sel.conf) return false;
  return inLockMcRange(row.lock?.entry, sel.mc);
}

export function reviewVisible<T extends ReviewFilterRow>(rows: T[], sel: ReviewSelection): T[] {
  return rows.filter((r) => matchReview(r, sel));
}

export function reviewStatRows<T extends ReviewFilterRow>(rows: T[], sel: { conf: ConfStep; mc: LockMcKey }): T[] {
  return rows.filter((r) => matchReviewStats(r, sel));
}

export function reviewHref(outcome: OutcomeFilter, conf: ConfStep, mc: LockMcKey): string {
  const p = new URLSearchParams();
  if (outcome !== "all") p.set("o", outcome);
  if (conf) p.set("conf", String(conf));
  if (mc !== "all") p.set("mc", mc);
  const q = p.toString();
  return q ? `/review?${q}` : "/review";
}

export function reviewScopeLabel(conf: ConfStep, mc: LockMcKey): string {
  const confPart = conf ? `lock conf ${conf}+` : "all confidence";
  if (mc === "all") return confPart;
  const label = LOCK_MC_RANGES.find((r) => r.key === mc)?.label ?? "";
  return `${confPart} · ${label}`;
}
