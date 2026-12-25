import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { backfillOrphanMints, insertRawEvent, insertTokenIfNew, rescueStuckSeenTokens } from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import { holdIfSniperOnly, onTradeForHeld, promoteHeld, runSniperHoldStep } from "@/lib/sniper-hold";
import { refreshMultiIntel } from "@/lib/multi-intel";

const SEED = "STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk";
const MAIN = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
let n = 0;

async function openDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await applyMigrations(db);
  await db.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES (${MAIN}, 'Main', true) ON CONFLICT (address) DO UPDATE SET enabled = true`);
  await db.execute(sql`UPDATE wallets SET enabled = true WHERE address = ${SEED}`);
  return { client, db };
}
async function buy(db: any, wallet: string, mint: string) {
  n += 1;
  await insertRawEvent(db, { signature: `sig-${n}`, slot: n, blockTime: new Date(), err: false, programs: [], source: null, wallet, mint, side: "buy", solDelta: -0.5, tokenDelta: 10, decimals: 6, venue: { venue: "pump.amm", graduated: false }, raw: {} } as any);
}
async function held(db: any, mint: string) {
  return asRows<any>(await db.execute(sql`SELECT sniper_hold, status, sniper_promote_reason FROM tokens WHERE mint = ${mint}`))[0];
}
async function jobs(db: any, mint: string) {
  return asRows<any>(await db.execute(sql`SELECT type FROM pipeline_jobs WHERE payload->>'mint' = ${mint}`)).map((r) => r.type);
}
const M = (c: string) => (c.repeat(40)).slice(0, 40);

describe("sniper hold lane", () => {
  it("holds a Seed sniper-only token and keeps it out of rescue", async () => {
    const { db } = await openDb();
    const mint = M("A");
    await buy(db, SEED, mint);
    expect(await backfillOrphanMints(db, 10)).toBe(1);
    expect((await held(db, mint)).sniper_hold).toBe(true);
    expect(await jobs(db, mint)).not.toContain("enrich_t0");
    expect(await rescueStuckSeenTokens(db, 40)).toBe(0);
  });

  it("does not hold a token a top-20 wallet pushed first", async () => {
    const { db } = await openDb();
    const mint = M("B");
    await buy(db, MAIN, mint);
    await backfillOrphanMints(db, 10);
    expect((await held(db, mint)).sniper_hold).toBe(false);
    expect(await jobs(db, mint)).toContain("enrich_t0");
    await buy(db, SEED, mint);
    expect(await onTradeForHeld(db, mint, SEED, "buy")).toBe(false);
    expect((await held(db, mint)).sniper_hold).toBe(false);
  });

  it("promotes when a top-20 wallet buys a held token", async () => {
    const { db } = await openDb();
    const mint = M("C");
    await buy(db, SEED, mint);
    await backfillOrphanMints(db, 10);
    expect(await onTradeForHeld(db, mint, SEED, "buy")).toBe(true);
    await buy(db, MAIN, mint);
    expect(await onTradeForHeld(db, mint, MAIN, "buy")).toBe(false);
    const h = await held(db, mint);
    expect(h.sniper_hold).toBe(false);
    expect(h.sniper_promote_reason).toBe("wallet");
    expect(await jobs(db, mint)).toContain("enrich_t0");
  });

  it("promotes held tokens by wallet sweep and leaves existing tokens alone", async () => {
    const { db } = await openDb();
    const mint = M("D");
    await buy(db, SEED, mint);
    await backfillOrphanMints(db, 10);
    const old = M("E");
    await insertTokenIfNew(db, { mint: old, status: "watching", score: 70 });
    await buy(db, MAIN, mint);
    const r = await runSniperHoldStep(db, Date.now() - 1);
    expect(r.promotedWallet).toBe(1);
    expect((await held(db, mint)).sniper_hold).toBe(false);
    expect((await held(db, old)).sniper_hold).toBe(false);
    expect((await held(db, old)).status).toBe("watching");
  });

  it("does not count Seed sniper toward the Multi Intel wallet count", async () => {
    const { db } = await openDb();
    const mint = M("F");
    const OTHER = "BmqMU1i8wnWW3qZQybYiGjWHzHoJWYVnULX8xGkvR19W";
    await db.execute(sql`INSERT INTO wallets (address, label, enabled) VALUES (${OTHER}, 'vsm', true) ON CONFLICT (address) DO UPDATE SET enabled = true`);
    await buy(db, SEED, mint);
    await buy(db, MAIN, mint);
    await refreshMultiIntel(db);
    let c = asRows<any>(await db.execute(sql`SELECT wallet_count FROM multi_intel WHERE mint = ${mint}`))[0];
    expect(c).toBeUndefined();
    await buy(db, OTHER, mint);
    await refreshMultiIntel(db);
    c = asRows<any>(await db.execute(sql`SELECT wallet_count FROM multi_intel WHERE mint = ${mint}`))[0];
    expect(Number(c.wallet_count)).toBe(2);
  });

  it("promotes a held token whose market cap reaches $11K", async () => {
    const { db } = await openDb();
    const mint = M("G");
    const low = M("H");
    for (const m of [mint, low]) {
      await buy(db, SEED, m);
    }
    await backfillOrphanMints(db, 10);
    const now = new Date().toISOString();
    await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"dex:" + mint}, ${JSON.stringify({ mcapUsd: 12500, observedAt: now, source: "dexscreener", pairCount: 1 })}::jsonb, now())`);
    await db.execute(sql`INSERT INTO market_cache(cache_key,payload,fetched_at) VALUES (${"dex:" + low}, ${JSON.stringify({ mcapUsd: 6000, observedAt: now, source: "dexscreener", pairCount: 1 })}::jsonb, now())`);
    const r = await runSniperHoldStep(db);
    expect(r.promotedMcap).toBe(1);
    expect((await held(db, mint)).sniper_promote_reason).toBe("mcap");
    expect((await held(db, low)).sniper_hold).toBe(true);
  });
});
