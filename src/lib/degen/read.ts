import { sql } from "drizzle-orm";
import { getDb, type AppDb } from "@/lib/db";
import { asRows, asNumber as n, asJson } from "@/lib/db/rows";
import { marketSql, points } from "../desk/evidence";
import { ms, type Row } from "../desk/read";
import { observe } from "./model";

export async function cohort(db: AppDb, date: string, now: number) {
  const start = date + "T00:00:00+05:30";
  const records = asRows<Row>(
    await db.execute(sql`
 with locks as (
 select coalesce(g.mint,c.mint) mint,c.symbol,c.mint is null archived,
 coalesce(g.first_locked_at,c.first_locked_at,c.locked_at) at_lock,
 coalesce(g.first_entry_mcap_usd,c.first_entry_mcap_usd,case when not c.relock then c.entry_mcap_usd end) base,
 case when not c.relock then c.entry_confidence end confidence,
 case when not c.relock then c.entry_liq_usd end depth,
 c.hit_2x_at from conf80_locks c full join conf80_lock_ledger g using(mint)
 ), selected as (
 select * from locks where at_lock>=${start}::timestamptz and at_lock<${start}::timestamptz+interval '24 hours'
 and at_lock<=${new Date(now).toISOString()}::timestamptz
 )
 select c.*,t.first_seen_at,t.symbol ticker,t.confidence current_conf,t.price_at,t.last_mcap_usd,case when t.score_breakdown->>'total'=t.score::text then t.score end score,
 d.review_status,d.manual_score,dn.status dn_status,s.cto_at,s.orders,
 exists(select 1 from social_reports where mint=c.mint and sources @> '[{"source":"X search (mint)","state":"ok"}]'::jsonb) social,
 exists(select 1 from fomo_lock_snapshots where mint=c.mint and lock_at=c.at_lock and pre_lock_theses>0) fomo,
 buys.demand,h.samples
 from selected c left join tokens t using(mint)
 left join desk_manual_inputs d using(mint) left join keel_deepnets_reviews dn using(mint)
 left join token_socials s using(mint)
 left join lateral (select count(*)::int demand from raw_events e join wallets w on w.address=e.wallet
 where e.mint=c.mint and not e.err and e.side='buy' and e.block_time<=c.at_lock) buys on true
 left join lateral (select jsonb_agg(jsonb_build_object('observed_at',observed_at,'source',source,'mcap_usd',mcap_usd,'liq_usd',liq_usd,'pace',pace,'share',share) order by observed_at,source) samples
 from (${marketSql}) a where a.mint=c.mint and observed_at>c.at_lock and observed_at<=c.at_lock+interval '8 hours' and mcap_usd>=0
 and c.base>=11000 and c.base<80000 and buys.demand>0 and not c.archived) h on true order by at_lock desc,c.mint`),
  );
  const excluded = { ledger: 0, baseline: 0, cap: 0, demand: 0 };
  const rows = records.flatMap((r) => {
    const lock = n(r.base),
      at = ms(r.at_lock)!;
    if (r.archived) {
      excluded.ledger++;
      return [];
    }
    if (!lock || lock < 0) {
      excluded.baseline++;
      return [];
    }
    if (lock < 11000 || lock >= 80000) {
      excluded.cap++;
      return [];
    }
    if (!n(r.demand)) {
      excluded.demand++;
      return [];
    }
    const entry = {
      at,
      lock,
      first: ms(r.first_seen_at),
      confidence: n(r.confidence),
      liq: n(r.depth),
    };
    const orders = asJson<Row[]>(r.orders);
    const paid =
      Array.isArray(orders) &&
      orders.some(
        (o) => o?.status === "approved" && Number(o.paymentTimestamp) > 0,
      );
    const mint = String(r.mint);
    return [
      {
        ...entry,
        mint,
        symbol: String(r.ticker || r.symbol || mint.slice(0, 6)),
        demand: Number(r.demand),
        current: n(r.current_conf),
        token: n(r.score),
        priceAt: ms(r.price_at),
        mc: n(r.last_mcap_usd),
        review: String(r.review_status ?? "Unreviewed"),
        manual: n(r.manual_score),
        dn: String(r.dn_status ?? "Unchecked"),
        catalysts: [
          r.social ? "X search" : null,
          r.fomo ? "FOMO at lock" : null,
          paid ? "DEX paid" : null,
          r.cto_at ? "CTO" : null,
        ].filter(Boolean),
        ...observe(
          entry,
          points(asJson<Row[]>(r.samples) ?? []),
          ms(r.hit_2x_at),
          now,
        ),
      },
    ];
  });
  return { rows, excluded, total: records.length, now, date };
}
export type Data = Awaited<ReturnType<typeof cohort>>;
const cache = new Map<string, { until: number; data: Promise<Data> }>();
export function loadDay(date: string) {
  const now = Date.now(),
    existing = cache.get(date);
  if (existing && existing.until > now) return existing.data;
  if (cache.size >= 10) cache.delete(cache.keys().next().value!);
  const data = getDb()
    .then((db) => cohort(db, date, now))
    .catch((err) => {
      if (cache.get(date)?.data === data) cache.delete(date);
      throw err;
    });
  cache.set(date, { until: now + 60000, data });
  return data;
}
