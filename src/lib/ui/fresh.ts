/**
 * Read-only Fresh Tokens data: Conf80 locks that were still on the bonding curve at lock
 * (`pre_graduation`). No writes.
 */
import { sql } from "drizzle-orm";
import { correctedPeaks } from "@/lib/logic/quote-read";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { MC_OK_SQL, confOf, type ConfStep } from "@/lib/ui/data";

export type Stage = "all" | "migrated" | "curve";
export type Life = "all" | "alive" | "dead";

export const STAGES: Stage[] = ["all", "migrated", "curve"];
export const LIVES: Life[] = ["all", "alive", "dead"];

export const stageOf = (v: unknown): Stage => (v === "migrated" || v === "curve" ? v : "all");
export const lifeOf = (v: unknown): Life => (v === "alive" || v === "dead" ? v : "all");
export const hit2xOf = (v: unknown): boolean => v === "1" || v === "true";

export type FreshRow = {
  mint: string;
  symbol: string;
  name: string | null;
  image: string | null;
  conf: number;
  entryMcap: number | null;
  lockAt: number | null;
  /** New pool time when it is after the lock; null = still on the curve. */
  migratedAt: number | null;
  peakX: number | null;
  nowX: number | null;
  hit2x: boolean;
  hit4x: boolean;
  dead: boolean;
};

export type FreshStats = {
  n: number;
  hit2x: number;
  hit2xPct: number | null;
  hit4x: number;
  hit4xPct: number | null;
  medPeakX: number | null;
  migrated: number;
  migratedPct: number | null;
  dead: number;
  deadPct: number | null;
};

const ms = (v: unknown): number | null => asDate(v)?.getTime() ?? null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown): boolean => v === true || v === "t" || v === "true";

/** Two minutes after lock, so a stale curve-pair timestamp is not treated as a migration. */
const MIG_AFTER_MS = 2 * 60_000;

function rowFrom(r: Record<string, unknown>): FreshRow {
  const entry = asNumber(r.entry_mcap_usd);
  const lockAt = ms(r.first_locked_at) ?? ms(r.locked_at);
  const pairAt = ms(r.pair_created_at);
  const graduated = bool(r.graduated);
  const migratedAt = graduated && pairAt != null && lockAt != null && pairAt > lockAt + MIG_AFTER_MS
    ? pairAt
    : graduated
      ? pairAt != null && lockAt != null && pairAt > lockAt
        ? pairAt
        : lockAt
      : null;
  const peakPct = asNumber(r.peak_gain_pct);
  const gainPct = asNumber(r.gain_pct);
  const peakMc = asNumber(r.peak_mcap_usd);
  const curMc = asNumber(r.cur_mcap_usd);
  let nowX = gainPct != null ? 1 + gainPct / 100 : entry && entry > 0 && curMc != null ? curMc / entry : null;
  let peakX = peakPct != null ? 1 + peakPct / 100 : entry && entry > 0 && peakMc != null ? peakMc / entry : null;
  if (nowX != null && peakX != null) peakX = Math.max(peakX, nowX);
  else if (nowX != null && peakX == null) peakX = nowX;
  const hit2x = r.hit_2x_at != null || (peakX != null && peakX >= 2);
  const hit4x = peakX != null && peakX >= 4;
  if (hit2x && peakX != null) peakX = Math.max(peakX, 2);
  return {
    mint: String(r.mint),
    symbol: str(r.symbol) ?? String(r.mint).slice(0, 6),
    name: str(r.name),
    image: str(r.image_url),
    conf: asNumber(r.entry_confidence) ?? 0,
    entryMcap: entry,
    lockAt,
    migratedAt,
    peakX,
    nowX,
    hit2x,
    hit4x,
    dead: nowX != null && nowX <= 0.5,
  };
}

const SELECT = `
  c.mint, t.symbol, t.name, t.image_url, c.entry_confidence, c.entry_mcap_usd,
  c.first_locked_at, c.locked_at, c.peak_gain_pct, c.gain_pct, c.peak_mcap_usd, c.cur_mcap_usd, c.hit_2x_at,
  t.graduated, t.dex_id, t.venue, t.pair_created_at, c.pre_graduation
`;
const FROM = `FROM conf80_locks c JOIN tokens t ON t.mint = c.mint LEFT JOIN intel_live l ON l.mint = t.mint`;

export async function loadFresh(db: AppDb): Promise<{ fresh: FreshRow[]; post: FreshRow[] }> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql.raw(`
    SELECT ${SELECT} ${FROM}
    WHERE ${MC_OK_SQL}
    ORDER BY COALESCE(c.first_locked_at, c.locked_at) DESC`)));
  const paired = rows.map((r) => ({ pre: bool(r.pre_graduation), row: rowFrom(r) }));
  const fixes = await correctedPeaks(db, paired.map(({ row }) => ({
    mint: row.mint,
    peak: row.peakX != null && row.entryMcap != null ? row.peakX * row.entryMcap : null,
    entry: row.entryMcap,
    current: row.nowX != null && row.entryMcap != null ? row.nowX * row.entryMcap : null,
  })));
  for (const { row } of paired) {
    const next = fixes.get(row.mint);
    if (next == null || !(row.entryMcap && row.entryMcap > 0)) continue;
    const peakX = Math.max(next / row.entryMcap, row.nowX ?? 0);
    row.peakX = peakX;
    row.hit2x = peakX >= 2;
    row.hit4x = peakX >= 4;
  }
  const fresh: FreshRow[] = [];
  const post: FreshRow[] = [];
  for (const { pre, row } of paired) (pre ? fresh : post).push(row);
  return { fresh, post };
}

export function freshStats(rows: FreshRow[]): FreshStats {
  const n = rows.length;
  const hit2x = rows.filter((r) => r.hit2x).length;
  const hit4x = rows.filter((r) => r.hit4x).length;
  const migrated = rows.filter((r) => r.migratedAt != null).length;
  const dead = rows.filter((r) => r.dead).length;
  const peaks = rows.map((r) => r.peakX).filter((x): x is number => x != null).sort((a, b) => a - b);
  const medPeakX = peaks.length ? (peaks.length % 2 ? peaks[(peaks.length - 1) / 2] : (peaks[peaks.length / 2 - 1] + peaks[peaks.length / 2]) / 2) : null;
  const pct = (v: number) => (n ? Math.round((v / n) * 100) : null);
  return { n, hit2x, hit2xPct: pct(hit2x), hit4x, hit4xPct: pct(hit4x), medPeakX, migrated, migratedPct: pct(migrated), dead, deadPct: pct(dead) };
}

export function filterFresh(rows: FreshRow[], stage: Stage, conf: ConfStep, hit2x: boolean, life: Life): FreshRow[] {
  return rows.filter((r) => {
    if (stage === "migrated" && r.migratedAt == null) return false;
    if (stage === "curve" && r.migratedAt != null) return false;
    if (conf && r.conf < conf) return false;
    if (hit2x && !r.hit2x) return false;
    if (life === "alive" && r.dead) return false;
    if (life === "dead" && !r.dead) return false;
    return true;
  });
}

/** Elapsed lock → migration, or "on curve". */
export function migratedLabel(migratedAt: number | null, lockAt: number | null): string {
  if (migratedAt == null) return "on curve";
  if (lockAt == null || migratedAt <= lockAt) return "migrated";
  const m = Math.round((migratedAt - lockAt) / 60_000);
  if (m < 60) return `${m} min after lock`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m after lock` : `${h}h after lock`;
}

export function freshHref(opts: { stage: Stage; conf: ConfStep; hit2x: boolean; life: Life; dn?: import("@/lib/ui/deepnets").DnFilter }): string {
  const p = new URLSearchParams();
  if (opts.stage !== "all") p.set("stage", opts.stage);
  if (opts.conf) p.set("conf", String(opts.conf));
  if (opts.hit2x) p.set("hit2x", "1");
  if (opts.life !== "all") p.set("status", opts.life);
  if (opts.dn && opts.dn !== "any") p.set("dn", opts.dn);
  const q = p.toString();
  return q ? `/fresh?${q}` : "/fresh";
}

export { confOf };
