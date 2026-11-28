import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { aPlusTelegramMessage, runAPlusStep } from "@/lib/alerts/a-plus";
import { applyMigrations } from "@/lib/db/migrate";
import { asRows } from "@/lib/db/rows";
import * as schema from "@/lib/db/schema";
import {
  evaluateAPlusCatalyst,
  volMcOf,
  type APlusInput,
} from "@/lib/logic/a-plus-catalyst";
import { DEFAULT_FILTERS, filterRows, type TokenRow } from "@/lib/tokens/view";

const now = new Date("2026-11-27T12:30:00Z");

function hoursAgo(hours: number): Date {
  return new Date(now.getTime() - hours * 3_600_000);
}

function base(overrides: Partial<APlusInput> = {}): APlusInput {
  return {
    mcapUsd: 70_000,
    liqUsd: 18_830, // 26.9% Liq/MC
    safety: 84,
    top10Pct: 25.9,
    pairAgeHours: 46.8,
    dexVolH1: 18_200, // 0.26 Vol/MC
    priceChange1hPct: 12,
    now,
    ...overrides,
  };
}

describe("evaluateAPlusCatalyst", () => {
  it("scenario 1: token under 1h old fails pair_age_lt_1h and does not qualify", () => {
    const ev = evaluateAPlusCatalyst(base({ pairAgeHours: 0.5 }));
    expect(ev.qualified).toBe(false);
    expect(ev.path).toBeNull();
    expect(ev.failReasons).toContain("pair_age_lt_1h");
  });

  it("scenario 2: hacked-shaped 1–72h token passes path_a_1_72h", () => {
    const ev = evaluateAPlusCatalyst(base());
    expect(ev.failReasons).toEqual([]);
    expect(ev.qualified).toBe(true);
    expect(ev.path).toBe("path_a_1_72h");
    expect(ev.metrics.liqMcPct).toBeCloseTo(26.9, 1);
    expect(ev.metrics.volMc).toBeCloseTo(0.26, 2);
    expect(ev.metrics.top10Pct).toBeCloseTo(25.9, 1);
    expect(ev.metrics.pairAgeHours).toBeCloseTo(46.8, 1);
  });

  it("scenario 3: stale >72h token with low Vol/MC fails stale_low_vol_mc", () => {
    const ev = evaluateAPlusCatalyst(base({ pairAgeHours: 80, dexVolH1: 2_800, gmgnVolMcap: 0.04 }));
    expect(ev.qualified).toBe(false);
    expect(ev.path).toBeNull();
    expect(ev.failReasons).toContain("stale_low_vol_mc");
  });

  it("scenario 4: >72h volume wakeup passes path_b_wakeup_72h_plus", () => {
    const ev = evaluateAPlusCatalyst(
      base({
        pairAgeHours: 96,
        liqUsd: 17_500,
        mcapUsd: 70_000, // 25% Liq/MC
        safety: 80,
        top10Pct: 28,
        dexVolH1: 14_000, // 0.20 Vol/MC
        priceChange1hPct: 8,
      }),
    );
    expect(ev.failReasons).toEqual([]);
    expect(ev.qualified).toBe(true);
    expect(ev.path).toBe("path_b_wakeup_72h_plus");
    expect(ev.metrics.liqMcPct).toBeCloseTo(25, 1);
    expect(ev.metrics.volMc).toBeCloseTo(0.2, 2);
  });

  it("scenario 5: bad top10 like WOOPY 935% or missing Liq/MC is rejected cleanly", () => {
    const woopy = evaluateAPlusCatalyst(base({ top10Pct: 935 }));
    expect(woopy.qualified).toBe(false);
    expect(woopy.failReasons).toContain("top10_gt_40_or_invalid");
    expect(woopy.metrics.top10Pct).toBe(935);

    const missing = evaluateAPlusCatalyst(base({ liqUsd: null, mcapUsd: 70_000 }));
    expect(missing.qualified).toBe(false);
    expect(missing.failReasons).toContain("liq_mc_lt_20_or_missing");

    const zeroLiq = evaluateAPlusCatalyst(base({ liqUsd: 0 }));
    expect(zeroLiq.failReasons).toContain("liq_mc_lt_20_or_missing");
  });

  it("uses max(DexScreener volH1/MC, GMGN vol_mcap) and ignores null/NaN", () => {
    expect(volMcOf(18_200, 70_000, 0.04)).toBeCloseTo(0.26, 2);
    expect(volMcOf(null, 70_000, 0.22)).toBeCloseTo(0.22, 2);
    expect(volMcOf(Number.NaN, 70_000, null)).toBeNull();
    const ev = evaluateAPlusCatalyst(base({ dexVolH1: 1_000, gmgnVolMcap: 0.26 }));
    expect(ev.qualified).toBe(true);
    expect(ev.metrics.volMc).toBeCloseTo(0.26, 2);
  });

  it("path A can pass on buy pressure alone, and vetoes >+100% 1h blow-offs", () => {
    const viaBuys = evaluateAPlusCatalyst(
      base({ dexVolH1: 1_000, gmgnVolMcap: 0.02, buyPressure: 0.71 }),
    );
    expect(viaBuys.qualified).toBe(true);
    expect(viaBuys.path).toBe("path_a_1_72h");
    expect(viaBuys.metrics.buyPressurePct).toBeCloseTo(71, 0);

    const blowoff = evaluateAPlusCatalyst(base({ priceChange1hPct: 120 }));
    expect(blowoff.qualified).toBe(false);
    expect(blowoff.failReasons).toContain("blowoff_1h_gt_100");
  });

  it("normalizes GMGN top10 fractions and rejects unknown pair age", () => {
    const frac = evaluateAPlusCatalyst(base({ top10Pct: undefined, gmgnTop10Rate: 0.259 }));
    expect(frac.qualified).toBe(true);
    expect(frac.metrics.top10Pct).toBeCloseTo(25.9, 1);

    const unknown = evaluateAPlusCatalyst(base({ pairAgeHours: null, pairCreatedAt: null }));
    expect(unknown.qualified).toBe(false);
    expect(unknown.failReasons).toContain("pair_age_unknown");
  });
});

describe("A+ Only filter", () => {
  const lock = {
    lockedAt: "2026-11-26T00:00:00Z",
    entryConfidence: 83,
    minConfidence: 80,
    entryPriceUsd: 1,
    entryMcapUsd: 50_000,
    gainPct: 10,
    peakGainPct: 20,
    entrySafety: 80,
    entryMomentum: 70,
    entryFlow: 65,
  };
  const row = (p: Partial<TokenRow>): TokenRow => ({
    mint: "m",
    symbol: null,
    name: null,
    imageUrl: null,
    status: "watching",
    createdAt: null,
    priceUsd: null,
    mcapUsd: 50_000,
    entryMcapUsd: 50_000,
    liqUsd: 15_000,
    volH1: null,
    holders: null,
    confidence: 85,
    confDelta: null,
    safety: 80,
    momentum: 70,
    flow: 65,
    gainPct: 10,
    peakGainPct: 20,
    drawdownPct: 0,
    late: false,
    conviction: false,
    launchpad: null,
    gmgn: null,
    lock,
    ...p,
  });

  it("narrows Conf80 locked rows to A+ at lock, not a later or current qualification", () => {
    const pass = evaluateAPlusCatalyst(base());
    const fail = evaluateAPlusCatalyst(base({ pairAgeHours: 80, dexVolH1: 2_000 }));
    const rows = [
      row({ mint: "hacked", aPlus: pass, lock: { ...row({}).lock!, aPlusAtLock: true } }),
      row({ mint: "later", aPlus: pass, lock: { ...row({}).lock!, aPlusAtLock: false } }),
      row({ mint: "stale", aPlus: fail, lock: { ...row({}).lock!, aPlusAtLock: false } }),
      row({ mint: "unlocked", lock: null, aPlus: pass }),
    ];
    expect(filterRows(rows, DEFAULT_FILTERS).map((r) => r.mint)).toEqual(["hacked", "later", "stale"]);
    expect(filterRows(rows, { ...DEFAULT_FILTERS, aPlusOnly: true }).map((r) => r.mint)).toEqual(["hacked"]);
  });
});

describe("A+ Telegram message", () => {
  it("labels the path and includes DexScreener, RugCheck, and Luminos links", () => {
    const ev = evaluateAPlusCatalyst(base());
    const mint = "FK7bc3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxpump";
    const text = aPlusTelegramMessage({ mint, symbol: "hacked", mcapUsd: 69_900, liqUsd: 18_800 }, ev);
    expect(text).toContain("⚡ A+ CATALYST · $hacked");
    expect(text).toContain("Path: 1–72h Breakout");
    expect(text).toContain("Liq/MC 26.9%");
    expect(text).toContain("1h Vol/MC 0.26");
    expect(text).toContain(`https://dexscreener.com/solana/${mint}`);
    expect(text).toContain(`https://rugcheck.xyz/tokens/${mint}`);
    expect(text).toContain("https://luminos.capital");
    expect(aPlusTelegramMessage({ mint, symbol: "WAKE" }, evaluateAPlusCatalyst(base({ pairAgeHours: 96, dexVolH1: 14_000 })))).toContain(
      "Path: 72h+ Volume Wakeup",
    );
  });
});

describe("A+ persistence and alert idempotency", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const oldMint = "Old11111111111111111111111111111111111111111";
  const newMint = "New11111111111111111111111111111111111111111";

  beforeAll(async () => {
    await applyMigrations(db);
  }, 30_000);

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await client.close();
  });

  async function seedToken(mint: string, symbol: string, hoursOld: number) {
    const created = hoursAgo(hoursOld).toISOString();
    await db.execute(sql`
      INSERT INTO tokens (
        mint, symbol, status, score, confidence,
        last_mcap_usd, last_liq_usd, last_vol_h1, last_price_change_h1,
        pair_created_at, top10_pct, gmgn
      ) VALUES (
        ${mint}, ${symbol}, 'candidate', 100, 85,
        70000, 18830, 18200, 12,
        ${created}::timestamptz, 25.9,
        '{"safety":84,"momentum":70,"flow":65,"volMcap":0.04,"buyPressure":0.55}'::jsonb
      )
      ON CONFLICT (mint) DO UPDATE SET
        last_mcap_usd = 70000, last_liq_usd = 18830, last_vol_h1 = 18200,
        last_price_change_h1 = 12, pair_created_at = ${created}::timestamptz,
        top10_pct = 25.9, confidence = 85,
        gmgn = '{"safety":84,"momentum":70,"flow":65,"volMcap":0.04,"buyPressure":0.55}'::jsonb
    `);
    await db.execute(sql`
      INSERT INTO conf80_locks (
        mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_liq_usd, last_updated_at
      ) VALUES (${mint}, ${symbol}, now(), 85, 70000, 18830, now())
      ON CONFLICT (mint) DO NOTHING
    `);
  }

  function telegramEnv() {
    vi.stubEnv("TELEGRAM_ALERTS_ENABLED", "1");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:fake-for-mock-only");
    vi.stubEnv("TELEGRAM_CHAT_ID", "-100123");
  }

  const okFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ ok: true, result: { message_id: 44 } }), { status: 200 });

  it("scenario 6+7: backfills historical locks with zero Telegram, then alerts a new qualifier once", async () => {
    telegramEnv();
    await seedToken(oldMint, "OLD", 46.8);
    const fetchMock = vi.fn(okFetch);
    const first = await runAPlusStep(db, { fetcher: fetchMock, now });
    expect(first.evaluated).toBeGreaterThanOrEqual(1);
    expect(first.qualified).toBeGreaterThanOrEqual(1);
    expect(first.sent).toBe(0);
    expect(first.backfilled).toBeGreaterThanOrEqual(1);
    expect(fetchMock).not.toHaveBeenCalled();

    const notes = asRows<{ n: number }>(await db.execute(sql`
      SELECT count(*)::int AS n FROM keel_notifications WHERE kind = 'a_plus'
    `));
    expect(Number(notes[0]?.n)).toBeGreaterThanOrEqual(1);

    const second = await runAPlusStep(db, { fetcher: fetchMock, now });
    expect(second.sent).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    await seedToken(newMint, "NEW", 20);
    const third = await runAPlusStep(db, { fetcher: fetchMock, now });
    expect(third.sent).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.body));
    expect(body.text).toContain("⚡ A+ CATALYST · $NEW");

    const fourth = await runAPlusStep(db, { fetcher: fetchMock, now });
    expect(fourth.sent).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
