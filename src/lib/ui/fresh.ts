/** Fresh Tokens is a projection of the same Conf80 lock cohort as Review. */
import type { EntryBand } from "./entry-bands";
import type { AppDb } from "@/lib/db/index";
import { confOf, loadReview, reviewStats, statsEligible, type ConfStep, type Outcome, type ReviewRow } from "@/lib/ui/data";

export type Stage = "all" | "migrated" | "curve";
export type Life = "all" | Outcome;
export const STAGES: Stage[] = ["all", "migrated", "curve"];
export const LIVES: Life[] = ["all", "win", "open", "loss"];
export const stageOf = (v: unknown): Stage => v === "migrated" || v === "curve" ? v : "all";
export const lifeOf = (v: unknown): Life => v === "win" || v === "open" || v === "loss" ? v : v === "dead" ? "loss" : "all";
export const hit2xOf = (v: unknown): boolean => v === "1" || v === "true";

export type FreshRow = ReviewRow & {
  conf: number;
  entryMcap: number | null;
  lockAt: number | null;
  migrated: boolean;
  /** Only a credible, post-lock pool creation time; graduation can be known without a timestamp. */
  migratedAt: number | null;
  hit2x: boolean;
};

export function freshRowFrom(r: ReviewRow): FreshRow {
  const lockAt = r.lock?.at ?? null;
  const migrated = r.graduated;
  const migratedAt = migrated && r.pairCreatedAt != null && lockAt != null && r.pairCreatedAt >= lockAt
    ? r.pairCreatedAt : null;
  return { ...r, conf: r.lock?.conf ?? 0, entryMcap: r.lock?.entry ?? null, lockAt, migrated, migratedAt, hit2x: r.outcome === "win" };
}

export async function loadFresh(db: AppDb, includeHidden = true): Promise<{ fresh: FreshRow[]; post: FreshRow[] }> {
  const rows = (await loadReview(db, includeHidden)).map(freshRowFrom);
  return { fresh: rows.filter((r) => r.preGrad), post: rows.filter((r) => !r.preGrad) };
}

export function freshStats(rows: FreshRow[]) {
  const s = reviewStats(rows);
  const eligible = rows.filter(statsEligible);
  const migrated = eligible.filter((r) => r.migrated).length;
  const pct = (n: number) => s.locks ? Math.round(n / s.locks * 100) : null;
  return { ...s, n: s.locks, hit2x: s.win, hit2xPct: pct(s.win), hit4xPct: pct(s.hit4x), migrated, migratedPct: pct(migrated), lossPct: pct(s.loss) };
}

export function filterFresh(rows: FreshRow[], stage: Stage, conf: ConfStep, hit2x: boolean, life: Life): FreshRow[] {
  return rows.filter((r) => {
    if (stage === "migrated" && !r.migrated) return false;
    if (stage === "curve" && r.migrated) return false;
    if (conf && r.conf < conf) return false;
    if (hit2x && (!statsEligible(r) || !r.hit2x)) return false;
    if (life !== "all" && (!statsEligible(r) || r.outcome !== life)) return false;
    return true;
  });
}

export function migratedLabel(migratedAt: number | null, lockAt: number | null, migrated: boolean): string {
  if (!migrated) return "on curve";
  if (migratedAt == null || lockAt == null || migratedAt < lockAt) return "migrated · time unknown";
  const m = Math.floor((migratedAt - lockAt) / 60_000);
  if (m === 0) return "<1 min after lock";
  if (m < 60) return `${m} min after lock`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m after lock` : `${h}h after lock`;
}

export function freshHref(opts: { stage: Stage; conf: ConfStep; hit2x: boolean; life: Life; dn?: import("@/lib/ui/deepnets").DnFilter; visibleOnly?: boolean; mc?: EntryBand }): string {
  const p = new URLSearchParams();
  if (opts.visibleOnly) p.set("scope", "visible");
  if (opts.mc && opts.mc !== "any") p.set("mc", opts.mc);
  if (opts.stage !== "all") p.set("stage", opts.stage);
  if (opts.conf) p.set("conf", String(opts.conf));
  if (opts.hit2x) p.set("hit2x", "1");
  if (opts.life !== "all") p.set("status", opts.life);
  if (opts.dn && opts.dn !== "any") p.set("dn", opts.dn);
  const q = p.toString();
  return q ? `/fresh?${q}` : "/fresh";
}
export { confOf };
