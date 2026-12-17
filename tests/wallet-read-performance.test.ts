import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { walletReview } from "@/lib/wallets/review";
import { asRows } from "@/lib/db/rows";

const pg = new PGlite();
const db = drizzle(pg, { schema });
beforeAll(async () => { await applyMigrations(db); });
afterAll(async () => { await pg.close(); });

it("coalesces outcome queries but always reads the current wallet tracking flag", async () => {
  const spy = vi.spyOn(db, "execute");
  try {
    await Promise.all([walletReview(db, "24h"), walletReview(db, "24h")]);
    // Two fresh wallet-list queries + ONE expensive joined outcome query.
    expect(spy).toHaveBeenCalledTimes(3);
    await db.execute(sql`UPDATE wallets SET enabled = false`);
    spy.mockClear();
    const review = await walletReview(db, "24h");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(review.wallets.every((w) => !w.enabled)).toBe(true);
  } finally { spy.mockRestore(); }
});

it("keeps cached outcomes isolated from another database handle", async () => {
  const other = drizzle(pg, { schema });
  const spy = vi.spyOn(other, "execute");
  try {
    await walletReview(other, "24h");
    expect(spy).toHaveBeenCalledTimes(2);
  } finally { spy.mockRestore(); }
});

it("provides usable indexes matching poll, directory and real-buy query predicates", async () => {
  // Force index consideration only to prove eligibility, not a production speed claim.
  await db.execute(sql`SET enable_seqscan = off`);
  try {
    for (const [query, name] of [
      [sql`EXPLAIN (FORMAT JSON) SELECT address FROM wallets WHERE enabled = true
        ORDER BY last_polled_at ASC NULLS FIRST LIMIT 500`, "wallets_enabled_poll_order_idx"],
      [sql`EXPLAIN (FORMAT JSON) SELECT slug FROM public_figures
        ORDER BY lower(name), slug LIMIT 30`, "public_figures_directory_order_idx"],
      [sql`EXPLAIN (FORMAT JSON) SELECT wallet, mint, min(COALESCE(block_time, ingested_at))
        FROM raw_events WHERE side = 'buy' AND NOT COALESCE(err, false) AND mint IS NOT NULL
        GROUP BY wallet, mint`, "raw_events_wallet_buy_review_idx"],
    ] as const) {
      expect(JSON.stringify(asRows(await db.execute(query)))).toContain(name);
    }
  } finally { await db.execute(sql`RESET enable_seqscan`); }
});
