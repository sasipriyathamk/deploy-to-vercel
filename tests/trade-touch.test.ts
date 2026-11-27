import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import {
  backfillOrphanMints,
  enqueueJob,
  enqueueTradeRecheck,
  insertRawEvent,
  insertTokenIfNew,
  rescueStuckSeenTokens,
} from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import { TRADE_RECHECK_DEDUPE_MS, shouldSkipTradeRecheck, tradeFollowup } from "@/lib/logic/trade-touch";
import { queueTradeFollowup } from "@/lib/pipeline";
import { shouldDiscoverToken } from "@/lib/logic/parse";

const wallet = "STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk";
const mint = "Mint111111111111111111111111111111111111111";

async function openDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await applyMigrations(db);
  return { client, db };
}

async function jobTypes(db: Awaited<ReturnType<typeof openDb>>["db"], status = "pending") {
  return asRows<{ type: string }>(
    await db.execute(sql`SELECT type FROM pipeline_jobs WHERE status = ${status} ORDER BY id`),
  ).map((row) => row.type);
}

describe("tradeFollowup decisions", () => {
  it("queues enrich_t0 for a new mint or a stuck seen token, including first-seen sells", () => {
    expect(tradeFollowup(null)).toBe("enrich_t0");
    expect(tradeFollowup({ status: "seen", lastCheckedAt: null })).toBe("enrich_t0");
    expect(tradeFollowup({ status: "seen", lastCheckedAt: new Date() })).toBe("enrich_t0");
  });

  it("queues a trade recheck for watching, candidate, and archived tokens", () => {
    const checked = new Date();
    expect(tradeFollowup({ status: "watching", lastCheckedAt: checked })).toBe("recheck_trade");
    expect(tradeFollowup({ status: "candidate", lastCheckedAt: checked })).toBe("recheck_trade");
    expect(tradeFollowup({ status: "archived", lastCheckedAt: checked })).toBe("recheck_trade");
  });

  it("ignores rejected junk and never uses wallet size or holds as an input", () => {
    expect(tradeFollowup({ status: "rejected_junk", lastCheckedAt: null })).toBeNull();
    expect(tradeFollowup({ status: "unknown_status", lastCheckedAt: null })).toBeNull();
  });

  it("collapses a burst of trades into one recheck window", () => {
    const now = new Date("2026-11-27T12:00:00Z");
    expect(shouldSkipTradeRecheck({ hasOpenJob: true, latestJobCreatedAt: null, now })).toBe(true);
    expect(
      shouldSkipTradeRecheck({
        hasOpenJob: false,
        latestJobCreatedAt: new Date(now.getTime() - 30_000),
        now,
      }),
    ).toBe(true);
    expect(
      shouldSkipTradeRecheck({
        hasOpenJob: false,
        latestJobCreatedAt: new Date(now.getTime() - TRADE_RECHECK_DEDUPE_MS - 1),
        now,
      }),
    ).toBe(false);
  });

  it("discovers both wallet buys and sells", () => {
    const buy = { err: false, side: "buy" as const, mint, wallet };
    const sell = { err: false, side: "sell" as const, mint, wallet };
    expect(shouldDiscoverToken(buy, new Set([wallet]))).toBe(true);
    expect(shouldDiscoverToken(sell, new Set([wallet]))).toBe(true);
    expect(shouldDiscoverToken(sell, new Set())).toBe(false);
  });
});

describe("trade followup wiring", () => {
  it("backfills an orphan sell and queues enrich_t0", async () => {
    const { client, db } = await openDb();
    try {
      await insertRawEvent(db, {
        signature: "sig-orphan-sell",
        slot: 1,
        blockTime: new Date(),
        err: false,
        programs: [],
        source: null,
        wallet,
        mint,
        side: "sell",
        solDelta: 0.4,
        tokenDelta: -10,
        decimals: 6,
        venue: { venue: "pump.amm", graduated: false },
        raw: {},
      });
      expect(await backfillOrphanMints(db, 10)).toBe(1);
      const token = asRows<{ status: string; last_checked_at: Date | string | null }>(
        await db.execute(sql`SELECT status, last_checked_at FROM tokens WHERE mint = ${mint}`),
      )[0];
      expect(token?.status).toBe("seen");
      expect(token?.last_checked_at).toBeNull();
      expect(await jobTypes(db)).toEqual(["enrich_t0"]);
      expect(await backfillOrphanMints(db, 10)).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("rescues stuck seen tokens that have no enrich_t0 job", async () => {
    const { client, db } = await openDb();
    try {
      await insertTokenIfNew(db, { mint, status: "seen", score: 50, firstSeenAt: new Date() });
      expect(await rescueStuckSeenTokens(db, 10)).toBe(1);
      expect(await jobTypes(db)).toEqual(["enrich_t0"]);
      expect(await rescueStuckSeenTokens(db, 10)).toBe(0);
    } finally {
      await client.close();
    }
  });

  it("re-queues enrich_t0 when a later buy hits a stuck seen mint", async () => {
    const { client, db } = await openDb();
    try {
      await insertTokenIfNew(db, { mint, status: "seen", score: 50, firstSeenAt: new Date() });
      expect(await queueTradeFollowup(db, mint)).toBe("enrich_t0");
      expect(await queueTradeFollowup(db, mint)).toBe("enrich_t0");
      expect(await jobTypes(db)).toEqual(["enrich_t0"]);
    } finally {
      await client.close();
    }
  });

  it("dedupes a burst of buy/sell rechecks on a watching token", async () => {
    const { client, db } = await openDb();
    try {
      await insertTokenIfNew(db, {
        mint,
        status: "watching",
        score: 70,
        firstSeenAt: new Date(),
        lastCheckedAt: new Date(Date.now() - 10 * 60_000),
      });
      expect(await queueTradeFollowup(db, mint)).toBe("recheck_trade");
      expect(await queueTradeFollowup(db, mint)).toBe("recheck_trade");
      expect(await enqueueTradeRecheck(db, mint)).toBe(false);
      expect(await jobTypes(db)).toEqual(["recheck_trade"]);
    } finally {
      await client.close();
    }
  });

  it("queues a revival recheck for archived tokens without opening enrich_t0", async () => {
    const { client, db } = await openDb();
    try {
      await insertTokenIfNew(db, {
        mint,
        status: "archived",
        score: 40,
        firstSeenAt: new Date(),
        archivedAt: new Date(),
        lastCheckedAt: new Date(Date.now() - 60 * 60_000),
      });
      expect(await queueTradeFollowup(db, mint)).toBe("recheck_trade");
      expect(await jobTypes(db)).toEqual(["recheck_trade"]);
    } finally {
      await client.close();
    }
  });

  it("does not enqueue a second trade recheck inside the 90s window after the first job finishes", async () => {
    const { client, db } = await openDb();
    try {
      await insertTokenIfNew(db, { mint, status: "candidate", score: 60, firstSeenAt: new Date() });
      expect(await enqueueTradeRecheck(db, mint)).toBe(true);
      await db.execute(sql`UPDATE pipeline_jobs SET status = 'done', locked_at = NULL`);
      expect(await enqueueTradeRecheck(db, mint)).toBe(false);
      await enqueueJob(db, "recheck_trade", { mint: "other" }, new Date());
      expect(await jobTypes(db)).toEqual(["recheck_trade"]);
    } finally {
      await client.close();
    }
  });
});
