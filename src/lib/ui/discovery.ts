import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";

export async function loadActivity(db: AppDb) {
  const rows = asRows<{ bucket: number; buys: number }>(
    await db.execute(sql`
 select floor(extract(epoch from now()-r.ingested_at)/300)::int bucket,count(*)::int buys
 from raw_events r join wallets w on w.address=r.wallet and w.enabled
 where not r.err and r.side='buy' and r.mint is not null and r.ingested_at>now()-interval '1 hour' and r.ingested_at<=now()
 group by 1`),
  );
  const bars: number[] = Array(12).fill(0);
  for (const row of rows) bars[11 - row.bucket] = row.buys;
  return bars;
}
