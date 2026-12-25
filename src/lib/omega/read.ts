import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asDate, asNumber as num, asRows, asJson } from "@/lib/db/rows";
import type { MentionSources } from "@/lib/socials/mentions";
import { omega } from "./score";

type Row = Record<string, unknown>;
const ms = (x: unknown) => asDate(x)?.getTime() ?? null;

// Single statement gives every row the same read snapshot. Never select raw
// wallet addresses, review notes, credentials or future outcome columns for the client.
export async function loadOmega(db: AppDb, mint?: string) {
  const rows = asRows<Row>(
    await db.execute(sql`
 with flow as (
 select r.mint,count(distinct wallet) filter(where side='buy')::int buyers,
 count(distinct wallet) filter(where side='buy' and block_time>=now()-interval '30 minutes')::int recent,
 count(distinct wallet) filter(where side='sell' and block_time>=now()-interval '30 minutes')::int sellers,
 max(block_time) filter(where side='buy') last_buy
 from raw_events r join wallets w on w.address=r.wallet and w.enabled and w.role is distinct from 'sniper_source'
 where not r.err and r.mint is not null and r.ingested_at<=now() and r.block_time between now()-interval '24 hours' and now()
 and r.side in ('buy','sell') and r.mint in (select mint from conf80_locks) ${mint ? sql`and r.mint=${mint}` : sql``}
 group by r.mint
 )
 select now() stamp,t.mint,t.symbol,t.image_url,t.first_seen_mcap_usd,c.locked_at,c.entry_mcap_usd,flow.buyers,flow.recent,flow.sellers,flow.last_buy,
 quote.mc,quote.at price_at,t.last_checked_at,t.last_liq_usd,t.confidence,
 d.status,d.wallet_supply_pct,d.safe_liquidity,d.updated_at review_at,p.sources,f.pre_lock_authors,f.captured_at,
 ranks.readings,captures.path,t.price_at liq_at,cl.liq_usd curve_liq,cl.at curve_at
 from conf80_locks c join tokens t on t.mint=c.mint left join flow on flow.mint=t.mint
 left join omega_curve_liq cl on cl.mint=t.mint left join intel_live l on l.mint=t.mint
 left join lateral (select * from (values (t.last_mcap_usd,t.price_at),(l.mcap_usd,l.price_at),(c.cur_mcap_usd,c.last_updated_at)) v(mc,at)
 where at<=now() and mc>0 order by at desc limit 1) quote on true
 left join keel_deepnets_reviews d on d.mint=t.mint and d.updated_at<=now()
 left join token_public_mentions p on p.mint=t.mint
 left join lateral (select pre_lock_authors,captured_at from fomo_lock_snapshots where mint=t.mint and captured_at<=now() and lock_at<=now() order by captured_at desc,id desc limit 1) f on true
 left join lateral (select jsonb_agg(x) readings from (
 select observed_at,holder_count,smart_degen_count,buy_pressure,metrics->>'swaps1h' swaps,metrics->>'botDegenRate' bots,bundler_rate,top10_rate
 from token_score_history where mint=t.mint and source='rank' and observed_at between now()-interval '60 minutes' and now()
 order by observed_at desc,id desc limit 150) x) ranks on true
 left join lateral (select jsonb_agg(y order by completed_at) path from (
 select kind,completed_at,keel_state->>'confidence' conf,coalesce(fields#>>'{liq_usd,v}',keel_state->>'liq_usd') liq,coalesce(fields#>>'{mcap_usd,v}',keel_state->>'mcap_usd') mc
 from capture_snapshots where mint=t.mint and status in ('complete','done','partial') and completed_at<=now() order by completed_at desc,id desc limit 8) y) captures on true
 where t.first_seen_at<=now() ${mint ? sql`and t.mint=${mint}` : sql``} order by flow.last_buy desc nulls last,c.locked_at desc,t.mint`),
  );
  const now = ms(rows[0]?.stamp) ?? Date.now();
  return {
    now,
    version: "omega-v2",
    items: rows.map((r) => {
      const ranks = (asJson<Row[]>(r.readings) ?? []).map((x) => ({
        at: ms(x.observed_at)!,
        holders: num(x.holder_count),
        smart: num(x.smart_degen_count),
        buy: num(x.buy_pressure),
        swaps: num(x.swaps),
        bots: num(x.bots),
        bundlers: num(x.bundler_rate),
        top10: num(x.top10_rate),
      }));
      const captures = asJson<Row[]>(r.path) ?? [];
      function latest(key: string, value: unknown, stamp: unknown) {
        const s = captures.findLast((x) => {
          const n = num(x[key]);
          return n != null && (key === "mc" ? n > 0 : n >= 0);
        });
        return s && (ms(s.completed_at) ?? 0) > (ms(stamp) ?? 0)
          ? [num(s[key]), ms(s.completed_at)]
          : [num(value), ms(stamp)];
      }
      const [mc, priceAt] = latest("mc", r.mc, r.price_at);
      const [liquidity, liquidityAt] = latest(
        "liq",
        r.last_liq_usd,
        r.liq_at,
      );
      const [confidence, confidenceAt] = latest(
        "conf",
        r.confidence,
        r.last_checked_at,
      );
      const lockMc = num(r.entry_mcap_usd);
      const lockedAt = ms(r.locked_at);
      const facts = {
        buyers: Number(r.buyers ?? 0),
        recent: Number(r.recent ?? 0),
        sellers: Number(r.sellers ?? 0),
        first: num(r.first_seen_mcap_usd),
        mc,
        priceAt,
        liquidity,
        liquidityAt,
        confidence,
        confidenceAt,
        review: typeof r.status === "string" ? r.status : null,
        safe: typeof r.safe_liquidity === "boolean" ? r.safe_liquidity : null,
        supply: num(r.wallet_supply_pct),
        reviewAt: ms(r.review_at),
        authorsAt: ms(r.captured_at),
        curveLiq: num(r.curve_liq),
        curveLiqAt: ms(r.curve_at),
      };
      return {
        mint: String(r.mint),
        symbol: String(r.symbol || String(r.mint).slice(0, 6)),
        image: typeof r.image_url === "string" ? r.image_url : null,
        lastBuy: ms(r.last_buy),
        lockMc,
        lockedAt,
        lockRatio: lockMc != null && lockMc > 0 && mc != null && mc > 0 &&
          priceAt != null && lockedAt != null && priceAt >= lockedAt ? mc / lockMc : null,
        ...facts,
        path: captures.map((x) => ({
          kind: x.kind === "lock" ? "Lock sample" : String(x.kind),
          at: ms(x.completed_at),
          mc: num(x.mc),
        })),
        ...omega({
          ...facts,
          now,
          ranks,
          mentions: asJson<MentionSources>(r.sources) ?? {},
          authors: num(r.pre_lock_authors),
        }),
      };
    }),
  };
}
export type Board = Awaited<ReturnType<typeof loadOmega>>;
export type Item = Board["items"][number];
