import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { isDnStatus, type DeepnetsReview, type DnStatus } from "@/lib/ui/deepnets";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const bool = (v: unknown): boolean | null => (v === true || v === "t" || v === "true" ? true : v === false || v === "f" || v === "false" ? false : null);

export function reviewFromRow(r: Record<string, unknown>): DeepnetsReview | null {
  const mint = str(r.mint);
  if (!mint || !isDnStatus(r.status)) return null;
  return {
    mint,
    status: r.status,
    walletSupplyPct: asNumber(r.wallet_supply_pct),
    safeLiquidity: bool(r.safe_liquidity),
    note: str(r.note), savedAt: asDate(r.created_at)?.getTime(),
  };
}

/** One batched read for every mint on the page. */
export async function loadDeepnetsReviews(db: AppDb, mints: string[]): Promise<Record<string, DeepnetsReview>> {
  const ids = [...new Set(mints.filter(Boolean))];
  if (ids.length === 0) return {};
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT mint, status, wallet_supply_pct, safe_liquidity, created_at, ${ids.length === 1 ? sql`note` : sql`left(note,160) as note`}
    FROM keel_deepnets_reviews
    WHERE mint IN (${sql.join(ids.map((m) => sql`${m}`), sql`, `)})`));
  const out: Record<string, DeepnetsReview> = {};
  for (const r of rows) {
    const row = reviewFromRow(r);
    if (row) out[row.mint] = row;
  }
  return out;
}

export type InsertReview = {
  mint: string;
  status: DnStatus;
  walletSupplyPct: number | null;
  safeLiquidity: boolean | null;
  note: string | null;
};

export async function insertDeepnetsReview(db: AppDb, rec: InsertReview): Promise<{ ok: true; review: DeepnetsReview } | { ok: false; existing: DeepnetsReview | null }> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    INSERT INTO keel_deepnets_reviews (mint, status, wallet_supply_pct, safe_liquidity, note)
    VALUES (${rec.mint}, ${rec.status}, ${rec.walletSupplyPct}, ${rec.safeLiquidity}, ${rec.note})
    ON CONFLICT (mint) DO NOTHING
    RETURNING mint, status, wallet_supply_pct, safe_liquidity, note`));
  const made = rows[0] ? reviewFromRow(rows[0]) : null;
  if (made) return { ok: true, review: made };
  const have = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT mint, status, wallet_supply_pct, safe_liquidity, note FROM keel_deepnets_reviews WHERE mint = ${rec.mint}`));
  return { ok: false, existing: have[0] ? reviewFromRow(have[0]) : null };
}
