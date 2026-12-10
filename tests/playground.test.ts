import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { invalidatePlayground, loadPlayground } from "@/lib/playground/load";
import {
  activityFlag,
  applyFilters,
  buildStages,
  dippedThenRecovered,
  holdingUp,
  mcBand,
  mergeWallets,
  migrationClock,
  migrationStory,
  OPEN_FILTERS,
  peakBucket,
  scenarios,
  suspectPeak,
  tokenVerdict,
  walletNote,
  type PlayToken,
  type RawSnap,
} from "@/lib/playground/model";

const lock = Date.parse("2026-12-08T04:30:00.000Z");
const hour = 3_600_000;

describe("playground labels", () => {
  it("names chasing, holding up and watching without changing a score", () => {
    expect(tokenVerdict(89, true)).toBe("chasing");
    expect(tokenVerdict(88, true)).toBe("holding");
    expect(tokenVerdict(88, false)).toBe("watching");
    expect(tokenVerdict(null, false)).toBe("watching");
    expect(holdingUp({ mc: 10, liq: 10, holders: 100 }, { mc: 9, liq: 8, holders: 95 })).toBe(true);
    expect(holdingUp({ mc: 10, liq: 10, holders: 100 }, { mc: 8.9, liq: 8, holders: 95 })).toBe(false);
    expect(holdingUp({ mc: 10, liq: 10, holders: 100 }, { mc: 9, liq: 7.9, holders: 95 })).toBe(false);
    expect(holdingUp({ mc: 10, liq: 10, holders: 100 }, { mc: 9, liq: 8, holders: 94 })).toBe(false);
    expect(holdingUp({ mc: 10, liq: 0, holders: 100 }, { mc: 9, liq: 8, holders: 95 })).toBe(false);
  });

  it("buckets peak time, market cap and suspect ticks", () => {
    expect(peakBucket(false, 0.2)).toBe("no2x");
    expect(peakBucket(true, 0.6)).toBe("lt1");
    expect(peakBucket(true, 4.7)).toBe("h1_6");
    expect(peakBucket(true, 6)).toBe("h6");
    expect(peakBucket(true, null)).toBe("unk");
    expect(peakBucket(true, -1)).toBe("unk");
    expect(suspectPeak(100)).toBe(false);
    expect(suspectPeak(100.1)).toBe(true);
    expect(suspectPeak(1918)).toBe(true);
    expect(mcBand(19999)).toBe("u20");
    expect(mcBand(20000)).toBe("20_50");
    expect(mcBand(50000)).toBe("50_100");
    expect(mcBand(100000)).toBe("100_250");
    expect(mcBand(250000)).toBe("250p");
    expect(activityFlag(0.23, 4)).toBe(true);
    expect(activityFlag(0.22, 4)).toBe(false);
    expect(activityFlag(0.4, 3)).toBe(false);
  });

  it("counts a curve lock that later migrated, and refuses a pair time inside two minutes", () => {
    expect(migrationClock({ pre: true, graduated: true, lockAt: lock, pairAt: lock + 2 * hour, gradSnapAt: null })).toEqual({ migrated: true, at: lock + 2 * hour, source: "pair" });
    expect(migrationClock({ pre: true, graduated: true, lockAt: lock, pairAt: lock + 60_000, gradSnapAt: lock + 3 * hour }).source).toBe("snapshot");
    expect(migrationClock({ pre: true, graduated: true, lockAt: lock, pairAt: null, gradSnapAt: null })).toEqual({ migrated: true, at: null, source: "unknown" });
    expect(migrationClock({ pre: true, graduated: false, lockAt: lock, pairAt: null, gradSnapAt: null }).migrated).toBe(false);
    expect(migrationClock({ pre: false, graduated: true, lockAt: lock, pairAt: lock + hour, gradSnapAt: null }).migrated).toBe(false);
  });

  it("builds a path with a holding check, a late peak and a suspect flag", () => {
    const snap = (over: Partial<RawSnap>): RawSnap => ({
      kind: "lock", at: lock, mcap: 30_000, liq: 8_000, holders: 100, momentum: 70, smart: 4, kol: 1, volH1: null, volMc: null, graduated: false, ...over,
    });
    const built = buildStages({
      lockAt: lock, seenAt: lock - hour, seenMc: 12_000, entry: 30_000, lockLiq: 8_000, lockMom: 70,
      peakX: 3, peakAt: lock + 8 * hour, peakMc: 90_000, hit2xAt: lock + 3 * hour,
      nowMc: 40_000, nowAt: lock + 20 * hour, nowLiq: 9_000, nowHolders: 150, nowMom: 40,
      suspect: false, migratedAt: lock + 2 * hour, migSource: "pair",
      snaps: [snap({ kind: "discovery", at: lock - hour, mcap: 12_000 }), snap({})],
      probes: {
        m30: snap({ kind: "m30", at: lock + 30 * 60_000, mcap: 28_000, liq: 7_000, holders: 96, momentum: 60, smart: 5 }),
        h3: snap({ kind: "h3", at: lock + 3.5 * hour, mcap: 55_000, smart: 9, volMc: 0.3 }),
      },
      miles: [{ kind: "gain_2x", at: lock + 3 * hour, mcap: 60_000, off: null, note: null }],
      relock: false, firstLockAt: lock,
    });
    expect(built.held).toBe(true);
    expect(built.activity).toBe(true);
    expect(built.stages.map((s) => s.label)).toEqual(expect.arrayContaining(["Discovery", "Lock", "+30m", "+3–4h", "Migrated", "Hit 2x", "Peak", "Now"]));
    const hold = built.stages.find((s) => s.key === "m30");
    expect(hold?.verdict).toBe("holding");
    expect(built.stages.find((s) => s.label === "Lock")?.verdict).toBe("watching");
    expect(built.stages.find((s) => s.label === "Peak")?.hours).toBeCloseTo(8, 5);
    expect(built.phase.mig?.smart).toBeNull();
  });

  it("spots a 50% dip that later reached 2x, and says when wallet names are missing", () => {
    expect(dippedThenRecovered([
      { kind: "dip", at: lock, mcap: 10_000, off: 55, note: null },
      { kind: "gain_2x", at: lock + hour, mcap: 40_000, off: null, note: null },
    ], lock + hour, 2.4)).toBe(true);
    expect(dippedThenRecovered([
      { kind: "dip", at: lock, mcap: 10_000, off: 30, note: null },
    ], null, 1.2)).toBe(false);
    const merged = mergeWallets([
      { address: "Aaa", name: "Sniper", tag: "tracked", via: "buy", at: lock, sol: 1.2, usd: null, win30: null, pnl30: null, profit30: null, buys30: null },
      { address: "Aaa", name: null, tag: "smart", via: "book", at: null, sol: null, usd: null, win30: 0.62, pnl30: 1.2, profit30: 4000, buys30: 8 },
      { address: "Bbb", name: "Bee", tag: "kol", via: "cache", at: null, sol: null, usd: null, win30: null, pnl30: null, profit30: null, buys30: null },
    ]);
    expect(merged.wallets).toHaveLength(2);
    expect(merged.wallets[0]?.source).toContain("tracked wallet buy");
    expect(merged.wallets[0]?.source).toContain("smart-wallet book");
    expect(walletNote({ smartPath: [{ label: "lock", n: 4 }, { label: "migration", n: null }, { label: "peak", n: null }] }, [], 0)).toMatch(/addresses are not stored/i);
  });

  it("combines filters and tells the curve-to-migrated story", () => {
    const phase = {
      lock: { at: lock, mcap: 30_000, liq: 8_000, holders: 100, momentum: 70, smart: 4, kol: 1 },
      mig: { at: lock + 2 * hour, mcap: 50_000, liq: 12_000, holders: 140, momentum: 62, smart: 9, kol: 2 },
      peak: { at: lock + 8 * hour, mcap: 90_000, liq: null, holders: null, momentum: null, smart: 11, kol: null },
    };
    const row = (over: Partial<PlayToken>): PlayToken => ({
      mint: over.mint ?? "m", symbol: over.symbol ?? "M", name: null, image: null, lockAt: lock, lockDay: "2026-12-08",
      conf: 86, confBand: "b85", entry: 30_000, mcBand: "20_50", mig: "pre", migrated: true, migratedAt: lock + 2 * hour,
      migSource: "pair", hoursToMig: 2, peakX: 3, peakAt: lock + 8 * hour, hoursToPeak: 8, peakBucket: "h6",
      nowX: 1.2, nowMc: 36_000, outcome: "win", logOnly: false, relock: false, suspect: false, verdict: "watching",
      held: true, activity: false, dipRecover: false, intel: false, pro: null,
      phase, stages: [], wallets: [], walletMore: 0, walletNote: "", smartPath: [], ...over,
    });
    const rows = [
      row({ mint: "ran", symbol: "RAN", wallets: [{ address: "A", name: "A", tags: ["tracked"], at: lock, sol: 1, usd: null, win30: null, pnl30: null, profit30: null, buys30: null, source: "buy" }] }),
      row({ mint: "miss", symbol: "MISS", peakX: 1.2, outcome: "open", peakBucket: "no2x", hoursToPeak: 1, phase: { ...phase, lock: { ...phase.lock, momentum: 40, smart: 1 }, mig: { ...phase.mig, smart: 2 } } }),
      row({ mint: "curve", symbol: "CURVE", migrated: false, migratedAt: null, migSource: null, hoursToMig: null, peakX: 1.1, outcome: "open", peakBucket: "no2x" }),
      row({ mint: "chase", symbol: "CHASE", mig: "post", migrated: false, verdict: "chasing", outcome: "loss", peakX: 1.1, peakBucket: "no2x", hoursToPeak: 0.4, phase: { lock: { at: lock, mcap: 80_000, liq: null, holders: null, momentum: 92, smart: 2, kol: 0 }, mig: null, peak: null } }),
      row({ mint: "fast", symbol: "FAST", mig: "post", migrated: false, peakBucket: "lt1", hoursToPeak: 0.5, verdict: "chasing", outcome: "win" }),
      row({ mint: "bad", symbol: "LEAN", suspect: true, peakX: 1918, mig: "post", migrated: false }),
      row({ mint: "micro", symbol: "MICRO", entry: 15_000, mcBand: "u20", dipRecover: true, pro: { conf: 95, at: lock, entry: 15_000 } }),
      row({ mint: "re", symbol: "RE", relock: true, logOnly: true, entry: 700_000, mcBand: "250p", peakX: 1.1, outcome: "open", peakBucket: "no2x" }),
    ];
    const view = applyFilters(rows, { ...OPEN_FILTERS, outcomes: ["win"], migs: ["pre"], verdicts: ["watching"] });
    expect(view.map((r) => r.mint).sort()).toEqual(["micro", "ran"]);
    const dated = applyFilters(rows, { ...OPEN_FILTERS, from: "2026-12-09", to: "2026-12-09" });
    expect(dated).toHaveLength(0);
    const story = migrationStory(rows);
    expect(story.pre).toBe(5);
    expect(story.moved).toBe(4);
    expect(story.still).toBe(1);
    expect(story.x2).toBe(2);
    expect(story.text).toMatch(/bonding curve/);
    expect(story.text).toMatch(/later migrated/);
    expect(story.ran.medSmartMig).toBe(9);
    const names = scenarios(rows).map((s) => [s.id, s.count]);
    expect(names).toEqual(expect.arrayContaining([
      ["curve-migrated", 4],
      ["still-curve", 1],
      ["late", 2],
      ["fast", 1],
      ["chasing-died", 1],
      ["dip-recover", 1],
      ["micro-ran", 1],
      ["relock", 1],
      ["pro-ran", 1],
    ]));
  });
});

describe("playground load (pglite)", () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  const CURVE = "CurveMint111111111111111111111111";
  const CHASE = "ChaseMint1111111111111111111111111";
  const TRACKED = "DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge";
  const BOOK = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

  beforeAll(async () => { await applyMigrations(db); });
  afterAll(async () => { await client.close(); });

  it("reads locks, the migration path and stored wallet names in two queries worth of batches", async () => {
    invalidatePlayground();
    await db.execute(sql`INSERT INTO tokens (mint, symbol, name, status, score, confidence, graduated, pair_created_at, last_mcap_usd, last_liq_usd, total_holders, last_checked_at, first_seen_at, first_seen_mcap_usd)
      VALUES (${CURVE}, 'CURVE', 'Curve', 'watching', 80, 86, true, ${new Date(lock + 2 * hour)}, 40000, 9000, 160, ${new Date(lock + 20 * hour)}, ${new Date(lock - hour)}, 12000)`);
    await db.execute(sql`INSERT INTO tokens (mint, symbol, status, score, confidence, graduated, last_mcap_usd, last_checked_at)
      VALUES (${CHASE}, 'CHASE', 'watching', 80, 93, false, 10000, ${new Date(lock + 10 * hour)})`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_liq_usd, entry_momentum, peak_mcap_usd, peak_at, cur_mcap_usd, hit_2x_at, pre_graduation, relock, last_updated_at)
      VALUES (${CURVE}, 'CURVE', ${new Date(lock)}, 86, 30000, 8000, 70, 90000, ${new Date(lock + 8 * hour)}, 40000, ${new Date(lock + 3 * hour)}, true, false, ${new Date(lock + 20 * hour)})`);
    await db.execute(sql`INSERT INTO conf80_locks (mint, symbol, locked_at, entry_confidence, entry_mcap_usd, entry_momentum, peak_mcap_usd, peak_at, cur_mcap_usd, pre_graduation, last_updated_at)
      VALUES (${CHASE}, 'CHASE', ${new Date(lock)}, 93, 80000, 92, 90000, ${new Date(lock + 0.4 * hour)}, 10000, false, ${new Date(lock + 10 * hour)})`);
    await db.execute(sql`INSERT INTO capture_snapshots (mint, kind, status, completed_at, fields, keel_state) VALUES
      (${CURVE}, 'lock', 'done', ${new Date(lock)}, ${JSON.stringify({ mcap_usd: { v: 30000 }, liq_usd: { v: 8000 }, holder_count: { v: 100 }, smart_count: { v: 4 }, renowned_count: { v: 1 } })}::jsonb, ${JSON.stringify({ graduated: false, gmgn: { momentum: 70 } })}::jsonb),
      (${CURVE}, 'f60', 'done', ${new Date(lock + 2 * hour)}, ${JSON.stringify({ mcap_usd: { v: 52000 }, liq_usd: { v: 14000 }, holder_count: { v: 150 }, smart_count: { v: 9 } })}::jsonb, ${JSON.stringify({ graduated: true })}::jsonb)`);
    await db.execute(sql`INSERT INTO token_score_history (mint, observed_at, source, mcap_usd, liq_usd, holder_count, momentum, smart_degen_count, vol_mcap) VALUES
      (${CURVE}, ${new Date(lock + 30 * 60_000)}, 'gmgn', 28000, 7000, 96, 60, 5, 0.1),
      (${CURVE}, ${new Date(lock + 3.5 * hour)}, 'gmgn', 60000, 15000, 170, 55, 10, 0.31)`);
    await db.execute(sql`UPDATE wallets SET label = 'Sniper' WHERE address = ${TRACKED}`);
    await db.execute(sql`INSERT INTO raw_events (signature, wallet, mint, side, sol_delta, block_time) VALUES ('sig-curve', ${TRACKED}, ${CURVE}, 'buy', -1.4, ${new Date(lock - 20 * 60_000)})`);
    await db.execute(sql`INSERT INTO smart_wallets (address, name, label, labels, seen_mints, winrate_30d, pnl_30d, profit_30d, buys_30d)
      VALUES (${BOOK}, 'Ada', 'Ada', ARRAY['smart'], ARRAY[${CURVE}], 0.62, 1.5, 4200, 9)`);
    await db.execute(sql`INSERT INTO gmgn_state (k, v) VALUES (${`wallets:${CURVE}`}, ${JSON.stringify({ smart: [{ address: "BeeWallet111111111111111111111111", name: "Bee" }], kol: [] })})`);
    await db.execute(sql`INSERT INTO keel_notes (target_type, target_id, body, topic) VALUES ('token', ${CURVE}, 'held through migration', 'momentum')`);
    await db.execute(sql`INSERT INTO pro_suggested_alerts (mint, entry_at, confidence, source, rank, ref, entry_mcap, snapshot)
      VALUES (${CURVE}, ${new Date(lock)}, 95, 'test', 1, 1, 30000, '{}'::jsonb)`);

    const data = await loadPlayground(db);
    const curve = data.tokens.find((t) => t.mint === CURVE);
    const chase = data.tokens.find((t) => t.mint === CHASE);
    expect(curve).toBeTruthy();
    expect(curve).toMatchObject({ migrated: true, migSource: "pair", verdict: "holding", outcome: "win", activity: true, peakBucket: "h6" });
    expect(curve!.hoursToMig).toBeCloseTo(2, 5);
    expect(curve!.hoursToPeak).toBeCloseTo(8, 5);
    expect(curve!.phase.mig?.smart).toBe(9);
    expect(curve!.phase.lock.holders).toBe(100);
    expect(curve!.wallets.map((w) => w.name).sort()).toEqual(["Ada", "Bee", "Sniper"]);
    expect(curve!.wallets.find((w) => w.name === "Ada")?.win30).toBeCloseTo(0.62);
    expect(curve!.walletNote).toMatch(/Names on file/);
    expect(chase).toMatchObject({ verdict: "chasing", outcome: "loss", mig: "post" });
    expect(chase!.walletNote).toMatch(/addresses are not stored/i);
    expect(data.notes.map((n) => n.body)).toContain("held through migration");
    const story = migrationStory(data.tokens);
    expect(story.moved).toBe(1);
    expect(story.x2).toBe(1);
    const scene = scenarios(data.tokens);
    expect(scene.find((s) => s.id === "curve-migrated")?.count).toBe(1);
    expect(scene.find((s) => s.id === "chasing-died")?.count).toBe(1);
    expect(scene.find((s) => s.id === "late")?.mints).toContain(CURVE);
    expect(scene.find((s) => s.id === "pro-ran")?.mints).toContain(CURVE);
    const { createNote } = await import("@/lib/notes");
    const { PLAYGROUND_BOARD } = await import("@/lib/playground/model");
    const board = await createNote(db, { type: "token", id: PLAYGROUND_BOARD, body: "watch the late runners", topic: "other" });
    expect(board.target).toBe(PLAYGROUND_BOARD);
  });
});
