import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { decideT15, priceCrashed } from "@/lib/logic/funnel";
import { atLockPlus, atLockGMGN, backfillJoin, postLockBackfill, quarantinedPeak } from "@/lib/conf80/integrity";

it("does not promote on liquidity and an unknown price", () => {
  for (const price of [null, NaN, Infinity, -1]) expect(priceCrashed(price, 1)).toBe("unknown");
  expect(priceCrashed(1, null)).toBe("unknown");
  expect(priceCrashed(0, 1)).toBe("unknown");
  expect(priceCrashed(0.01, 1)).toBe(true);
  const result = decideT15({ liqUsd: 5000, volH1: null, volM5: null, t5VolM5: null,
    buysM5: null, buyersEstimate: null, priceUsd: null, mcapUsd: null, firstSeenPrice: 1,
    firstSeenAt: null, now: new Date(), alreadyWatching: false });
  expect(result).toMatchObject({ hits: ["liq"], promote: false, needsPrice: true, followups: [{type:"recheck_t60"}] });
});

it("keeps later observations separate and quarantines only exact episodes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table locks(mint text, locked_at timestamptz, peak_at timestamptz, entry_gmgn_at timestamptz,
        entry_safety int default 99, entry_momentum int, entry_flow int, a_plus_at_lock boolean default true);
      create table a_plus_evals(mint text,evaluated_at timestamptz,first_qualified_at timestamptz,qualified boolean);
      create table token_score_history(id int,mint text,observed_at timestamptz,safety int,momentum int,flow int);
      insert into locks(mint,locked_at,entry_gmgn_at) values
        ('a','2020-01-01','2020-01-01'),('b','2020-01-01','2020-01-01 00:01'),('c','2020-01-01',null);
      insert into a_plus_evals select mint,entry_gmgn_at,entry_gmgn_at,true from locks where mint!='c';
      insert into locks(mint,locked_at) values ('d','2020-01-01'),('e','2020-01-01');
      insert into a_plus_evals values ('d','2019-12-30','2019-12-30',true),('e','2019-12-31 23:45','2019-12-31 23:45',true);
      insert into token_score_history values (1,'c','2020-01-01 00:02',70,50,60);
    `);
    const data = await db.query(`select case when ${atLockGMGN} then c.entry_safety end safety,
      ${atLockPlus} plus, ${postLockBackfill} post from locks c ${backfillJoin} order by c.mint`);
    expect(data.rows).toMatchObject([
      {safety:99,plus:true,post:{}},
      {safety:null,plus:null,post:{gmgn:{safety:99},a_plus:{qualified:true}}},
      {safety:null,plus:null,post:{gmgn:{safety:70}}},
      {plus:null}, {plus:true}
    ]);
    const episodes = await db.query(`select ${quarantinedPeak("c")} bad from
      (select '84YPVYZNgKvp5cKTLZK2nZPoptGQXQuvKkdqzXnHpump' mint,
        '2026-12-18 23:06:23.137183+00'::timestamptz + i * interval '1 second' locked_at,
        '2026-12-20 20:30:18.154+00'::timestamptz peak_at from generate_series(0,1) i) c order by locked_at`);
    expect(episodes.rows).toEqual([{bad:true},{bad:false}]);
  } finally { await db.close(); }
}, 30000);
