import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import type { N } from "../desk/model";
export type Observation = {
  mint: string;
  stamp: string;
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
 insert into degen_samples(mint,bucket,observed_at,mc,liq,vol5,vol60,buys,sells)
 select x.mint,case when age_s<=150 then 0 else ceil(age_s/300)::int end,
 x.stamp,x.mc,x.liq,x.vol5,x.vol60,x.buys,x.sells
 from jsonb_to_recordset(${JSON.stringify(readings)}::jsonb) as x(mint text, stamp timestamptz, mc float8,liq float8,vol5 float8,vol60 float8,buys int,sells int)
 join conf80_locks c using(mint)
 cross join lateral (select extract(epoch from x.stamp-c.locked_at) age_s) a
 where not c.relock and c.entry_mcap_usd>=11000 and c.entry_mcap_usd<80000
 and x.mc>0 and age_s>0 and age_s<=7500 and x.stamp<=now()
 and exists(select 1 from raw_events e join wallets w on w.address=e.wallet where e.mint=x.mint and not e.err and e.side='buy' and e.block_time<=c.locked_at)
 on conflict do nothing`);
}
