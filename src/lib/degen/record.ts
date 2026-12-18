import type { MarketSnapshot } from "../logic/funnel";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import type { N } from "../desk/model";
export type Observation = {
  mint: string;
  stamp: string;
  price?: N;
  mc: number;
  liq: N;
  vol5: N;
  vol60: N;
  buys: N;
  sells: N;
};

// Keep the first server quote in each interval. Split the first 5 minutes
// so a quote at +10s cannot crowd out a sample near the +5m checkpoint.
export async function recordSamples(db: AppDb, readings: Observation[]) {
  await db.execute(sql`
 insert into degen_samples(mint,bucket,observed_at,mc,liq,vol5,vol60,buys,sells,price_usd)
 select x.mint,case when age_s<=150 then 0
   -- Keep a second quote near each checkpoint without replacing the first fill.
   when ceil(age_s/300) in (1,3,6,12,24) and age_s>ceil(age_s/300)*300-60
   then 100+ceil(age_s/300)::int else ceil(age_s/300)::int end,
 x.stamp,x.mc,x.liq,x.vol5,x.vol60,x.buys,x.sells,case when x.price>0 then x.price end
 from jsonb_to_recordset(${JSON.stringify(readings)}::jsonb) as x(mint text, stamp timestamptz, mc float8,liq float8,vol5 float8,vol60 float8,buys int,sells int,price float8)
 join conf80_locks c using(mint)
 cross join lateral (select extract(epoch from x.stamp-c.locked_at) age_s) a
 where not c.relock and c.entry_mcap_usd>=11000 and c.entry_mcap_usd<80000
 and x.mc>0 and age_s>0 and age_s<=7500 and x.stamp<=now()
 and exists(select 1 from raw_events e join wallets w on w.address=e.wallet where e.mint=x.mint and not e.err and e.side='buy' and e.block_time<=c.locked_at)
 on conflict do nothing`);
}

// One bounded write for an already fetched Intel batch. Keep provider
// timestamps even when Intel receives a cached quote.
export async function recordIntelBatch(
  db: AppDb,
  snaps: Map<string, MarketSnapshot>,
) {
  const readings: Observation[] = [];
  for (const [mint, s] of snaps) {
    if (
      s.source !== "dexscreener" ||
      !s.observedAt ||
      !Number.isFinite(Date.parse(s.observedAt)) ||
      !s.mcapUsd ||
      s.mcapUsd <= 0
    )
      continue;
    readings.push({
      mint,
      stamp: s.observedAt,
      price: s.priceUsd,
      mc: s.mcapUsd,
      liq: s.liqUsd,
      vol5: s.volM5,
      vol60: s.volH1,
      buys: s.buysM5,
      sells: s.sellsM5,
    });
  }
  if (readings.length)
    await recordSamples(db, readings).catch(() =>
      console.warn("Degen Intel samples skipped"),
    );
}
