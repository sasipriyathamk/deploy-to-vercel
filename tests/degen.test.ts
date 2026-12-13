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
