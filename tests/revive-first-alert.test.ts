import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import { enqueueJob, getToken } from "@/lib/db/repo";
import * as schema from "@/lib/db/schema";
import * as market from "@/lib/market";
import { processQueue, reviveToken, runArchiveAndRevive } from "@/lib/pipeline";
import { stampSnapshotReceipt } from "@/lib/logic/market-receipt.mjs";
import { buildConfidence } from "@/lib/logic/confidence";

const client = new PGlite();
const db = drizzle(client, { schema });

const IMPORT = "Keel historical import 2026-12-18";
const strong = {
  ...market.emptySnapshot("dexscreener"),
  priceUsd: 0.001,
  mcapUsd: 200_000,
  liqUsd: 30_000,
  volH1: 50_000,
  volM5: 2_000,
  buysM5: 40,
  sellsM5: 10,
  buysH1: 300,
  sellsH1: 100,
  pairCount: 1,
};

async function seedArchived(mint: string, opts: { firstAlertAt?: Date | null; price?: number; mcap?: number } = {}) {
  const fa = opts.firstAlertAt ?? null;
  await db.execute(sql`INSERT INTO tokens (mint, status, score, archive_reason, archived_at, first_seen_at, revive_count,
      first_alert_at, first_alert_price_usd, first_alert_mcap_usd, entry_at, entry_price_usd, entry_mcap_usd,
      last_price_usd, last_mcap_usd, last_liq_usd, last_vol_h1, top_holder_pct, mint_revoked, freeze_revoked, rugcheck_normalised)
    VALUES (${mint}, 'archived', 90, ${IMPORT}, now() - interval '2 days', now() - interval '4 days', 0,
      ${fa}, ${fa ? (opts.price ?? 0.0005) : null}, ${fa ? (opts.mcap ?? 100_000) : null},
      ${fa}, ${fa ? (opts.price ?? 0.0005) : null}, ${fa ? (opts.mcap ?? 100_000) : null},
      0.0009, 180000, 30000, 50000, 20, true, true, 10)`);
}

function mockMarket(snap = strong, verified=true) {
  vi.spyOn(market, "loadMarket").mockImplementation(async (_db,mint)=>verified?stampSnapshotReceipt({...snap,baseMint:mint,poolAddress:"fixture-pool",capOrigin:"dexscreener.marketCap"},mint,"pool"):snap);
  vi.spyOn(market, "loadRug").mockResolvedValue(null);
}

async function tradeRecheck(mint: string) {
  await enqueueJob(db, "recheck_trade", { mint }, new Date(Date.now() - 1000));
  await processQueue(db, 12, 20_000);
}

beforeAll(async () => { await applyMigrations(db); }, 30_000);
beforeEach(async () => {
  await db.execute(sql`TRUNCATE token_checks, pipeline_jobs, tokens CASCADE`);
  vi.spyOn(market, "getJupiterPrices").mockResolvedValue(new Map());
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => { await client.close(); });

const paths: [string, (mint: string) => Promise<unknown>][] = [
  ["wallet-trade revive", tradeRecheck],
  // The cron revive scan skips historical imports by design, so exercise it on a normal archive.
  ["cron revive", async (mint: string) => {
    await db.execute(sql`UPDATE tokens SET archive_reason = 'stale_1h' WHERE mint = ${mint}`);
    return runArchiveAndRevive(db, { dueLimit: 0, reviveLimit: 10 });
  }],
  ["manual revive", (mint) => reviveToken(db, mint)],
];

describe("revive stamps a missing first alert", () => {
  for (const [name, run] of paths) {
    it(`${name}: archived token with no first alert gets first_alert_at and entry_at`, async () => {
      mockMarket();
      await seedArchived("NoAlert111");
      const before = Date.now() - 1000;
      await run("NoAlert111");
      const t = await getToken(db, "NoAlert111");
      expect(t?.status).toBe("watching");
      expect(t?.reviveCount).toBe(1);
      expect(t?.firstAlertAt).toBeTruthy();
      expect(t!.firstAlertAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(t?.firstAlertPriceUsd).toBeCloseTo(0.001);
      expect(t?.firstAlertMcapUsd).toBeCloseTo(200_000);
      expect(t?.entryAt?.getTime()).toBe(t?.firstAlertAt?.getTime());
      expect(t?.entryPriceUsd).toBeCloseTo(0.001);
      expect(t?.entryMcapUsd).toBeCloseTo(200_000);
    });

    it(`${name}: archived token that already has a first alert keeps it untouched`, async () => {
      mockMarket();
      const original = new Date("2026-12-15T00:00:00Z");
      await seedArchived("HasAlert111", { firstAlertAt: original });
      await run("HasAlert111");
      const t = await getToken(db, "HasAlert111");
      expect(t?.status).toBe("watching");
      expect(t?.firstAlertAt?.getTime()).toBe(original.getTime());
      expect(t?.firstAlertPriceUsd).toBeCloseTo(0.0005);
      expect(t?.firstAlertMcapUsd).toBeCloseTo(100_000);
      expect(t?.entryAt?.getTime()).toBe(original.getTime());
      expect(t?.entryPriceUsd).toBeCloseTo(0.0005);
    });
  }

  it("does not stamp a broken anchor when the revive quote has no price or MC", async () => {
    mockMarket({ ...strong, priceUsd: null as unknown as number, mcapUsd: null as unknown as number });
    await seedArchived("NoQuote111");
    await tradeRecheck("NoQuote111");
    const t = await getToken(db, "NoQuote111");
    expect(t?.status).toBe("watching");
    expect(t?.firstAlertAt).toBeNull();
    expect(t?.entryAt).toBeNull();
  });

  it("unverified revive remains visible; later coherent quote fills anchor and entry exactly once",async()=>{
    mockMarket(strong,false);await seedArchived("DelayedProof111");await tradeRecheck("DelayedProof111");
    let t=await getToken(db,"DelayedProof111");expect(t?.status).toBe("watching");expect(t?.firstAlertAt).toBeNull();expect(t?.entryAt).toBeNull();
    mockMarket();await tradeRecheck("DelayedProof111");
    t=await getToken(db,"DelayedProof111");expect(t?.firstAlertAt).toBeTruthy();expect(t?.entryAt?.getTime()).toBe(t?.firstAlertAt?.getTime());expect(t?.entryPriceUsd).toBe(.001);
    const first=t?.entryAt?.getTime();mockMarket({...strong,priceUsd:.002,mcapUsd:400000});await tradeRecheck("DelayedProof111");
    t=await getToken(db,"DelayedProof111");expect(t?.entryAt?.getTime()).toBe(first);expect(t?.entryPriceUsd).toBe(.001);
  });
  it("does not revive (or stamp) an archived token under the $5K revive gate", async () => {
    mockMarket({ ...strong, liqUsd: 1000, volH1: 1000 });
    await seedArchived("Weak111");
    await tradeRecheck("Weak111");
    const t = await getToken(db, "Weak111");
    expect(t?.status).toBe("archived");
    expect(t?.firstAlertAt).toBeNull();
  });

  it("confidence can pass 80 once the revived token holds for 15 minutes", () => {
    const base = {
      lastPriceUsd: 0.001, lastMcapUsd: 200_000, firstAlertPriceUsd: 0.001, firstAlertMcapUsd: 200_000,
      athPriceUsd: 0.001, athMcapUsd: 200_000, liqUsd: 30_000, volM5: 2_000, volH1: 50_000, t5VolM5: null,
      topHolderPct: 20, mintRevoked: true, freezeRevoked: true, rugcheckNormalised: 10, alertPath: null,
    };
    const now = new Date("2026-12-20T00:00:00Z");
    const noAlert = buildConfidence({ ...base, now, firstAlertAt: null, firstAlertPriceUsd: null, firstAlertMcapUsd: null });
    expect(noAlert.confidence).toBe(80);
    const justRevived = buildConfidence({ ...base, now, firstAlertAt: now });
    expect(justRevived.confidence).toBe(84);
    const held = buildConfidence({ ...base, now, firstAlertAt: new Date(now.getTime() - 16 * 60_000) });
    expect(held.confidence).toBe(86);
  });
});
