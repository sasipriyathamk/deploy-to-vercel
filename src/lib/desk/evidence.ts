import { replay } from "./replay";
import type { Point } from "./replay";
import { asNumber as n, asRows, asDate } from "@/lib/db/rows";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
// Persist fresh observations only. Do not date a new score back to the price timestamp.
export async function recordEvidence(db: AppDb) {
  await db.execute(sql`
 insert into desk_evidence(mint,price_at,mc,liq,vol5,vol60,buys,sells,confidence,reasons,token_score)
 select c.mint,t.price_at,t.last_mcap_usd,t.last_liq_usd,t.last_vol_m5,t.last_vol_h1,t.last_buys_m5,t.last_sells_m5,t.confidence,
 case when t.confidence is distinct from prev.confidence then t.confidence_reasons end,
 case when t.score_breakdown->>'total'=t.score::text then t.score end
 from conf80_locks c join tokens t using(mint)
 left join lateral (select recorded_at,price_at,confidence from desk_evidence where mint=c.mint order by recorded_at desc limit 1) prev on true
 where t.price_at between now()-interval '10 minutes' and now()
 and t.price_at>coalesce(prev.price_at,coalesce(c.first_locked_at,c.locked_at)-interval '1 microsecond')
 and t.last_mcap_usd>=0 and coalesce(c.first_entry_mcap_usd,c.entry_mcap_usd)<=15000000
 and (t.confidence is distinct from prev.confidence or
 (coalesce(c.first_locked_at,c.locked_at)>=now()-interval '8 hours' and (prev.recorded_at is null or prev.recorded_at<=now()-interval '10 minutes')))
 on conflict do nothing`);
}

type Row = Record<string, unknown>;
export const marketSql = sql`select mint,observed_at,source,confidence,safety,momentum,flow,price_usd,mcap_usd,liq_usd,holder_count,null::float8 pace,null::float8 share,null::jsonb reasons,null::integer token_score from token_score_history
 union all select mint,recorded_at,'refresh',confidence,null,null,null,null,mc,liq,null,12*vol5/nullif(vol60,0),buys::float8/nullif(buys+sells,0),reasons,token_score from desk_evidence`;
export function points(rows: Row[]): Point[] {
  return rows.flatMap((r) => {
    const at = asDate(r.observed_at)?.getTime(),
      mc = n(r.mcap_usd);
    return at && mc !== null
      ? [
          {
            at,
            mc,
            liq: n(r.liq_usd),
            source: String(r.source),
            pace: n(r.pace),
            share: n(r.share),
            volume5: n(r.volume5),
            trades5: n(r.trades5),
          },
        ]
      : [];
  });
}

export async function daily(db: AppDb, date: string, now: number) {
  const start = date + "T00:00:00+05:30";
  const rows = asRows<Row>(
    await db.execute(sql`
 with locks as (
 select coalesce(c.mint,g.mint) mint,c.mint is null archived,c.symbol,coalesce(g.first_locked_at,c.first_locked_at,c.locked_at) at_lock,
 coalesce(g.first_entry_mcap_usd,c.first_entry_mcap_usd,case when not c.relock then c.entry_mcap_usd end) base,
 case when not c.relock then c.entry_liq_usd end depth
 from conf80_locks c full join conf80_lock_ledger g using(mint)
 ), cohort as (
 select * from locks where at_lock>=${start}::timestamptz and at_lock<${start}::timestamptz+interval '24 hours'
 )
 select c.*,exists(select 1 from raw_events e join wallets w on w.address=e.wallet where e.mint=c.mint and not e.err and e.side='buy' and e.block_time<=c.at_lock) tracked,
 path.samples from cohort c left join lateral (
 select jsonb_agg(jsonb_build_object('observed_at',observed_at,'source',source,'mcap_usd',mcap_usd,'liq_usd',liq_usd,'pace',pace,'share',share) order by observed_at,source) samples
 from (${marketSql}) h where not c.archived and h.mint=c.mint and observed_at between c.at_lock and c.at_lock+interval '8 hours' and mcap_usd>=0
 ) path on true order by at_lock desc,c.mint`),
  );
  return rows.map((r) => {
    const lock = n(r.base),
      at = asDate(r.at_lock)!.getTime();
    const excluded = r.archived
      ? "Ledger only"
      : !r.tracked
        ? "No pre-lock demand record"
        : !lock || lock <= 0
          ? "No baseline"
          : lock < 11000 || lock > 15000000
            ? "Log only"
            : null;
    return {
      mint: String(r.mint),
      symbol: String(r.symbol || String(r.mint).slice(0, 6)),
      at,
      ...(excluded
        ? {
            phase: excluded,
            result: "Excluded",
            double: "Excluded",
            base: null,
          }
        : replay(
            at,
            lock,
            n(r.depth),
            points((r.samples ?? []) as Row[]),
            now,
          )),
    };
  });
}
