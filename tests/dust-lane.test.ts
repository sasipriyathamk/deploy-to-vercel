import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { syncConf80 } from "@/lib/conf80/book";
import { applyMigrations } from "@/lib/db/migrate";
import { gainRefreshMints, hotLaneMints, watchingFreshness } from "@/lib/db/repo";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import * as market from "@/lib/market";
import type { MarketSnapshot } from "@/lib/logic/funnel";
import { refreshGains } from "@/lib/pipeline";

const client = new PGlite();
const db = drizzle(client, { schema });
const ago = (min: number) => new Date(Date.now() - min * 60_000);

function snap(mcap: number | null): MarketSnapshot {
  return {
    ...market.emptySnapshot("dexscreener"),
    priceUsd: mcap == null ? null : mcap / 1_000_000_000,
    mcapUsd: mcap,
    liqUsd: mcap == null ? null : 1_000,
    pairCount: mcap == null ? 0 : 1,
    observedAt: new Date().toISOString(),
  };
}

async function token(mint: string, mcap: number | null, ageMin: number, extra?: { conf?: number; score?: number }) {
  await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at)
    VALUES (${mint}, ${mint.slice(0, 6)}, 'watching', ${extra?.score ?? 55}, ${extra?.conf ?? 40}, ${mcap}, 0.00001, ${ago(ageMin)})`);
}

type Stored = {
  last_mcap_usd: number | null;
  last_checked_at: Date | string | null;
  price_at: Date | string | null;
  slow_checked_at: Date | string | null;
  score: number;
  confidence: number | null;
};

async function stored(mint: string): Promise<Stored> {
  return asRows<Stored>(await db.execute(sql`SELECT last_mcap_usd, last_checked_at, price_at, slow_checked_at, score, confidence
    FROM tokens WHERE mint = ${mint}`))[0]!;
}

async function stages(mint: string): Promise<string[]> {
  return asRows<{ stage: string }>(await db.execute(sql`SELECT stage FROM token_checks WHERE mint = ${mint} ORDER BY id`)).map((r) => r.stage);
}

function dex(byMint: Record<string, MarketSnapshot>) {
  return vi.spyOn(market, "getDexSnapshots").mockImplementation(async (_db, mints) => {
    const out = new Map<string, MarketSnapshot>();
    for (const mint of mints) out.set(mint, byMint[mint] ?? snap(null));
    return out;
  });
}

beforeAll(async () => { await applyMigrations(db); }, 30_000);
beforeEach(async () => {
  await db.execute(sql`TRUNCATE token_checks, tokens, conf80_locks, conf80_ready, capture_snapshots RESTART IDENTITY CASCADE`);
  vi.spyOn(market, "getJupiterPrices").mockResolvedValue(new Map());
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await client.close(); });

describe("slow lane freshness", () => {
  it("fully scores dust at confidence 90+ and cheap-updates a cap still above $50M", async () => {
    await token("runner", 2_000, 120, { conf: 91, score: 80 });
    await token("mega", 60_000_000, 120, { conf: 40, score: 55 });
    dex({ runner: snap(2_500), mega: snap(70_000_000) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 2 });
    expect(await stages("runner")).toEqual(["gain_refresh"]);
    expect(Number((await stored("runner")).last_mcap_usd)).toBe(2_500);
    const mega = await stored("mega");
    expect(Number(mega.last_mcap_usd)).toBe(70_000_000);
    expect(Number(mega.score)).toBe(55);
    expect(Number(mega.confidence)).toBe(40);
    expect(await stages("mega")).toEqual([]);

    await db.execute(sql`UPDATE tokens SET last_checked_at = now() - interval '90 minutes' WHERE mint = 'mega'`);
    dex({ mega: snap(20_000_000) });
    expect(await refreshGains(db, { mints: ["mega"], deadline: Date.now() + 45_000 })).toEqual({ updated: 1 });
    expect(Number((await stored("mega")).last_mcap_usd)).toBe(20_000_000);
    expect(await stages("mega")).toEqual(["gain_refresh"]);
  });

  it("keeps in-band and a dipped lock ahead of older dust", async () => {
    await token("inOld", 20_000, 40);
    await token("inNew", 12_000, 25);
    await token("locked", 2_000, 5, { conf: 86 });
    await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd)
      VALUES ('locked', ${ago(60)}, 86, 20000)`);
    for (let i = 0; i < 12; i++) await token(`dust${i}`, 1_000, 400);
    expect(await gainRefreshMints(db, 3)).toEqual(["inOld", "inNew", "locked"]);
  });

  it("stamps a no-quote dust token without a market observation, then fully refreshes it once a pair appears", async () => {
    await token("dust", 1_000, 180);
    dex({ dust: snap(null) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 0 });
    const missed = await stored("dust");
    expect(missed.slow_checked_at).not.toBeNull();
    expect(missed.price_at).toBeNull();
    expect(Number(missed.last_mcap_usd)).toBe(1_000);
    expect(new Date(missed.last_checked_at!).getTime()).toBeLessThan(Date.now() - 60 * 60_000);
    expect(await stages("dust")).toEqual([]);
    expect(await gainRefreshMints(db, 10)).not.toContain("dust");

    await db.execute(sql`UPDATE tokens SET slow_checked_at = now() - interval '2 hours' WHERE mint = 'dust'`);
    expect(await gainRefreshMints(db, 10)).toContain("dust");
    dex({ dust: snap(9_000) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 1 });
    const back = await stored("dust");
    expect(Number(back.last_mcap_usd)).toBe(9_000);
    expect(await stages("dust")).toEqual(["gain_refresh"]);
    expect(await gainRefreshMints(db, 10)).toContain("dust");
  });

  it("dips under $5K without leaving the book, then scores again as soon as MC is back in band", async () => {
    await token("runner", 20_000, 30, { conf: 88, score: 70 });
    dex({ runner: snap(3_000) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 1 });
    const dipped = await stored("runner");
    expect(Number(dipped.last_mcap_usd)).toBe(3_000);
    expect(await stages("runner")).toEqual(["gain_refresh"]);
    expect(await gainRefreshMints(db, 10)).not.toContain("runner");

    await db.execute(sql`UPDATE tokens SET last_checked_at = now() - interval '90 minutes' WHERE mint = 'runner'`);
    const scoreAfterDip = Number((await stored("runner")).score);
    dex({ runner: snap(3_200) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 1 });
    const stillDust = await stored("runner");
    expect(Number(stillDust.last_mcap_usd)).toBe(3_200);
    expect(Number(stillDust.score)).toBe(scoreAfterDip);
    expect(Number(stillDust.confidence)).toBe(Number(dipped.confidence));
    expect(await stages("runner")).toEqual(["gain_refresh"]);
    expect(stillDust.price_at).not.toBeNull();

    await db.execute(sql`UPDATE tokens SET last_checked_at = now() - interval '90 minutes' WHERE mint = 'runner'`);
    dex({ runner: snap(12_000) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 })).toEqual({ updated: 1 });
    expect(Number((await stored("runner")).last_mcap_usd)).toBe(12_000);
    expect(await stages("runner")).toEqual(["gain_refresh", "gain_refresh"]);
    expect(await gainRefreshMints(db, 10)).toContain("runner");
  });

  it("fully refreshes a locked token that dipped, including when the quote is still dust", async () => {
    await token("locked", 2_000, 5, { conf: 86 });
    await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd)
      VALUES ('locked', ${ago(30)}, 86, 18000)`);
    for (let i = 0; i < 10; i++) await token(`old${i}`, 800, 500);
    dex({ locked: snap(null) });
    expect(await refreshGains(db, { mints: ["locked"], deadline: Date.now() + 45_000 })).toEqual({ updated: 0 });
    expect(await stages("locked")).toEqual(["gain_refresh_unavailable"]);
    expect((await stored("locked")).slow_checked_at).toBeNull();
    expect((await gainRefreshMints(db, 1))[0]).toBe("locked");

    dex({ locked: snap(2_400) });
    expect(await refreshGains(db, { deadline: Date.now() + 45_000 }).then((r) => r.updated)).toBeGreaterThanOrEqual(1);
    expect(await stages("locked")).toContain("gain_refresh");
    expect(Number((await stored("locked")).last_mcap_usd)).toBe(2_400);

    await db.execute(sql`UPDATE tokens SET last_checked_at = now() - interval '90 minutes' WHERE mint = 'locked'`);
    dex({ locked: snap(15_000) });
    await refreshGains(db, { mints: ["locked"], deadline: Date.now() + 45_000 });
    expect(Number((await stored("locked")).last_mcap_usd)).toBe(15_000);
    await db.execute(sql`UPDATE tokens SET last_checked_at = now() - interval '10 minutes' WHERE mint = 'locked'`);
    expect(await hotLaneMints(db)).toContain("locked");
  });

  it("does not write a dust quote that arrives after the deadline", async () => {
    await token("quoted", 1_000, 120);
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.spyOn(market, "getDexSnapshots").mockImplementation(async () => {
      clock = 30_000;
      return new Map([["quoted", snap(2_000)]]);
    });
    expect(await refreshGains(db, { mints: ["quoted"], deadline: 26_000 })).toEqual({ updated: 0 });
    expect(market.getDexSnapshots).toHaveBeenCalled();
    vi.mocked(Date.now).mockRestore();
    const late = await stored("quoted");
    expect(Number(late.last_mcap_usd)).toBe(1_000);
    expect(late.price_at).toBeNull();
    expect(late.slow_checked_at).toBeNull();
  });

  it("stamps a no-quote dust batch that was already fetched when the deadline passed", async () => {
    await token("miss", 1_000, 120);
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.spyOn(market, "getDexSnapshots").mockImplementation(async () => {
      clock = 30_000;
      return new Map([["miss", snap(null)]]);
    });
    const result = await refreshGains(db, { mints: ["miss"], deadline: 26_000 });
    expect(market.getDexSnapshots).toHaveBeenCalled();
    vi.mocked(Date.now).mockRestore();
    expect(result).toEqual({ updated: 0 });
    const missed = await stored("miss");
    expect(missed.slow_checked_at).not.toBeNull();
    expect(Number(missed.last_mcap_usd)).toBe(1_000);
    expect(missed.price_at).toBeNull();
    const old = asRows<{ old: boolean }>(await db.execute(sql`SELECT last_checked_at < now() - interval '30 minutes' AS old FROM tokens WHERE mint = 'miss'`))[0];
    expect(old?.old).toBe(true);
  });

  it("counts a token fresh from price_at and splits hot, in-band, and dust", async () => {
    await db.execute(sql`INSERT INTO tokens (mint, status, confidence, last_mcap_usd, last_checked_at, price_at)
      VALUES
        ('hot', 'watching', 82, 20000, now() - interval '3 hours', now()),
        ('band', 'watching', 40, 15000, now() - interval '3 hours', NULL),
        ('dust', 'watching', 40, 1000, now() - interval '3 hours', now()),
        ('never', 'watching', 40, NULL, NULL, NULL)`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, locked_at, entry_confidence, entry_mcap_usd)
      VALUES ('hot', now() - interval '2 hours', 82, 15000)`);
    const fresh = await watchingFreshness(db);
    expect(fresh.total).toBe(4);
    expect(fresh.neverChecked).toBe(1);
    expect(fresh.stale30m).toBe(2);
    expect(fresh.bands.hot).toMatchObject({ total: 1, stale30m: 0 });
    expect(fresh.bands.hot.p50AgeSeconds).toBeLessThan(120);
    expect(fresh.bands.inBand).toMatchObject({ total: 1, stale30m: 1 });
    expect(fresh.bands.inBand.p50AgeSeconds!).toBeGreaterThan(9_000);
    expect(fresh.bands.dust).toMatchObject({ total: 2, stale30m: 1 });
    expect(fresh.bands.hot.total + fresh.bands.inBand.total + fresh.bands.dust.total).toBe(fresh.total);
  });

  it("leaves a no-quote stamp out of Conf80 freshness so a capture snapshot can still lock", async () => {
    const mint = "Snap1111111111111111111111111111111111111111";
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, last_mcap_usd, last_price_usd, last_checked_at, pair_created_at, top10_pct)
      VALUES (${mint}, 'Snap', 'watching', 90, 86, 3000, 0.00001, now() - interval '2 hours', now() - interval '5 hours', 20)`);
    dex({ [mint]: snap(null) });
    await refreshGains(db, { deadline: Date.now() + 45_000 });
    const after = await stored(mint);
    expect(after.slow_checked_at).not.toBeNull();
    expect(new Date(after.last_checked_at!).getTime()).toBeLessThan(Date.now() - 30 * 60_000);
    await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, status, completed_at, fields)
      VALUES (${mint}, 'manual', 'done', now(), ${JSON.stringify({ mcap_usd: { v: 12_500, s: "dex", st: "landed" } })}::jsonb)`);
    const out = await syncConf80(db);
    expect(out.locked).toBe(1);
    const lock = asRows<{ entry_mcap_usd: number; mcap_source: string }>(
      await db.execute(sql`SELECT entry_mcap_usd, mcap_source FROM conf80_locks WHERE mint = ${mint}`),
    )[0];
    expect(Number(lock?.entry_mcap_usd)).toBe(12_500);
    expect(lock?.mcap_source).toBe("capture_snapshot");
  });
});
