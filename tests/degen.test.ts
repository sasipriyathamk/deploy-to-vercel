import { activity, latestQuote, support } from "@/lib/degen/activity";
import { recordSamples } from "@/lib/degen/record";
import { it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { applyMigrations } from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import { rank, observe } from "@/lib/degen/model";
import { cohort } from "@/lib/degen/read";

const m = 60000,
  at = 100 * m,
  entry = { at, first: 85 * m, confidence: 88, lock: 50500, liq: 13200 };
const p = (min: number, x: number) => ({
  at: at + min * m,
  mc: x * entry.lock,
  liq: 15000,
  source: "rank",
});
it("assigns V0 at first lock without imputing unknown evidence", () => {
  expect(rank(entry)).toMatchObject({ score: 90, parts: [40, 20, 15, 15] });
  for (const patch of [
    { first: at + 1 },
    { liq: null },
    { confidence: 79 },
    { lock: 80000 },
  ])
    expect(rank({ ...entry, ...patch }).score).toBeNull();
  expect(
    rank({ ...entry, first: 70 * m, lock: 20000, liq: 15000, confidence: 83 })
      .score,
  ).toBe(80);
});
it("keeps later doubles separate from a stopped paper observation", () => {
  const row = observe(
    entry,
    [p(2, 1), p(5, 0.6), p(12, 2)],
    at + 12 * m,
    at + 15 * m,
  );
  expect(row).toMatchObject({
    score: 90,
    outcome: "Stop −30%",
    minutes: 12,
    returns: [-40, 100, null, null, null],
  });
});
it("rejects hindsight, bad entries and interrupted paths", () => {
  const run = (pairs: number[][]) =>
    observe(
      entry,
      pairs.map(([a, b]) => p(a, b)),
      at + 200 * m,
      at + 150 * m,
    );
  expect(
    run([
      [1, 1],
      [32, 2],
    ]),
  ).toMatchObject({ minutes: null, outcome: "Sparse" });
  expect(
    run([
      [1, 1.3],
      [2, 1],
      [10, 2],
    ]).outcome,
  ).toBe("Outside limits");
  expect(
    run([
      [5, 1],
      [35, 2],
    ]).outcome,
  ).toBe("Target 2×");
  expect(run([[6, 1]]).outcome).toBe("No early sample");
});
it("uses IST and admits only first locks with recorded tracked demand", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    await applyMigrations(db);
    await client.exec(`
insert into wallets(address) values ('tracked');
insert into tokens(mint,symbol,first_seen_at) select i::text,'TEST','2026-12-12 18:20Z' from generate_series(1,5)i;
insert into conf80_locks(mint,locked_at,entry_confidence,entry_mcap_usd,entry_liq_usd)
 select mint,'2026-12-12 18:30Z',85,case when mint='5' then 80000 else 30000 end,15000 from tokens;
insert into raw_events(signature,wallet,mint,side,block_time,err) select mint,case when mint='4' then 'unknown' else 'tracked' end,mint,'buy',case when mint='2' then '2026-12-12 18:31Z'::timestamptz else '2026-12-12 18:29Z'::timestamptz end,mint='3' from tokens;
insert into token_score_history(mint,source,confidence,observed_at,mcap_usd,liq_usd) values ('1','rank',88,'2026-12-12 18:31Z',30000,16000),('1','rank',88,'2026-12-12 18:35Z',61000,17000);`);
    const data = await cohort(
      db,
      "2026-12-13",
      Date.parse("2026-12-13T12:00Z"),
    );
    expect(data.excluded).toMatchObject({ demand: 3, cap: 1 });
    expect(data.rows).toMatchObject([
      { mint: "1", score: 100, outcome: "Target 2×" },
    ]);
    const quote = {
      mint: "1",
      stamp: "2026-12-12T18:32:00Z",
      mc: 34000,
      liq: 15500,
      vol5: 2400,
      vol60: 12000,
      buys: 42,
      sells: 12,
    };
    await recordSamples(db, [
      quote,
      { ...quote, mint: "2" },
      { ...quote, mint: "5" },
    ]);
    await recordSamples(db, [{ ...quote, mc: 90000 }]);
    expect(
      (await client.query("select mint,mc from degen_samples")).rows,
    ).toEqual([{ mint: "1", mc: 34000 }]);
    await client.exec(`
    insert into capture_snapshots(mint,kind,completed_at,fields) values ('1','trigger','2026-12-12 18:45Z','{"mcap_usd":{"v":45000},"liq_usd":{"v":16000}}');
    insert into fomo_cache(mint,body) values ('thesis2:1','{"v":2,"items":[{"text":"example"}]}');
    insert into conf80_lock_ledger(mint,first_locked_at,first_liq_usd,first_confidence,first_seen_at,first_entry_mcap_usd)
    values ('1','2026-12-12 18:30Z',15000,85,'2026-12-12 18:20Z',30000);
    update conf80_locks set relock=true,entry_confidence=80,entry_liq_usd=7000 where mint='1';`);
    const row = (await cohort(db, "2026-12-13", Date.now())).rows[0];
    expect(row).toMatchObject({
      score: 100,
      liq: 15000,
      confidence: 85,
      trade: { entry: 30000, target: 60000, stop: 21000, last: 61000 },
    });
    expect(row.returns[1]).toBe(50);
    expect(row.catalysts.join()).toContain("FOMO cache");
    expect(row.sources).toContain("dex sample");
    await client.exec(`insert into intel_entries(mint,entry_at,entry_source,snapshot) values ('1','2026-12-12 18:30Z','lock','{"conf":88,"smart":4,"momentum":80}');
    insert into intel_live(mint,price_at,mcap_usd,liq_usd) values('1',now()-interval '1 minute',1566,530);
    update tokens set price_at=now()-interval '5 minutes',last_mcap_usd=36606 where mint='1';`);
    const fresh = (await cohort(db, "2026-12-13", Date.now())).rows[0];
    expect(fresh).toMatchObject({
      feed: "Keel Intel",
      mc: 1566,
      smart: 4,
      score: 100,
    });
    expect(activity(fresh, Date.now())).toBe("MC below $5K");
    expect(support(fresh)).toEqual([
      "FOMO · 1 posts",
      "Intel smart count proxy · 4",
    ]);
    expect(support({ ...fresh, dn: "clean", intelCount: 0 })[1]).toBe(
      "Deepnets · clean / 0 Intel",
    );
  } finally {
    await client.close();
  }
}, 30000);

it("flags incomplete checkpoints and limits pattern observations to eight hours", () => {
  const sample = observe(
    entry,
    [p(1, 1), p(478, 2), p(490, 0.01)],
    at + 478 * m,
    at + 900 * m,
  );
  expect(sample.pattern).toBe("Delayed runner");
  expect(sample.gaps).toContain("5 checkpoints unavailable");
  expect(sample.outcome).toBe("Sparse");
});
it("keeps the original score after recovery and exhaustion", () => {
  const path = [p(1, 1), p(9, 0.7), p(20, 1.05)];
  expect(observe(entry, path, null, at + 21 * m)).toMatchObject({
    score: 90,
    pattern: "Recovery runner",
  });
  expect(
    observe(entry, [...path, p(30, 3), p(40, 0.5)], at + 30 * m, at + 40 * m),
  ).toMatchObject({ score: 90, pattern: "Exhaustion" });
});
it("expires confirmation, distinguishes unknown from high risk and preserves V0", () => {
  const path = [p(1, 1), { ...p(10, 1.2), pace: 1.6, share: 0.58 }];
  expect(observe(entry, path, null, at + 10 * m)).toMatchObject({
    confirmation: 100,
    risk: "Low",
    score: 90,
  });
  expect(observe(entry, path, null, at + 26 * m)).toMatchObject({
    confirmation: null,
    risk: "Unknown",
    score: 90,
  });
  expect(observe(entry, [p(1, 1), p(4, 0.5)], null, at + 5 * m)).toMatchObject({
    confirmation: null,
    risk: "High",
    trade: { worst: -50 },
  });
});
it("quarantines Tuzki, drained pools and stale data without changing the frozen score", () => {
  const q = {
    lock: 36606,
    mc: 1566,
    priceAt: at,
    feed: "Live",
    depthNow: 525,
    dead: false,
  };
  expect(activity(q, at)).toBe("MC below $5K");
  expect(activity({ ...q, mc: 6000, dead: true }, at)).toBe("Lifecycle dead");
  expect(activity({ ...q, mc: 6000, depthNow: 499 }, at)).toBe(
    "Depth below $500",
  );
  expect(activity({ ...q, mc: 5200 }, at)).toBe("Down ≥85%");
  expect(activity({ ...q, mc: 6000 }, at + 31 * m)).toBe("Needs price");
  expect(activity({ ...q, mc: 5000, lock: 30000 }, at)).toBe("Active");
  expect(
    latestQuote(
      [
        q,
        { ...q, priceAt: at + 1, mc: 40000 },
        { ...q, priceAt: at - 1, mc: 36606 },
      ],
      at,
    ).mc,
  ).toBe(1566);
});
