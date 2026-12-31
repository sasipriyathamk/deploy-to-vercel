import { quarantinedPeak } from "@/lib/conf80/integrity";
import {current} from "../ui/ownership.mjs";
import { isDnStatus } from "../ui/deepnets";
import { sql } from "drizzle-orm";
import { getDb, type AppDb } from "@/lib/db";
import { asRows, asDate, asNumber as n, asJson } from "@/lib/db/rows";
import { buyerQuality } from "@/lib/buyer-quality/score";
import {
  match,
  compare,
  type Order,
  day,
  score,
  stats,
  type Token,
  type Status,
} from "./model";

export type Row = Record<string, unknown>;
export const ms = (v: unknown) => asDate(v)?.getTime() ?? null;
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const rate = (v: unknown) => (n(v) == null ? null : 100 * n(v)!);
const link = (v: unknown) =>
  typeof v === "string" && /^https:\/\//i.test(v) ? v : null;

// Keep lock metadata separate from the bounded, indexed snapshot reads.
export async function index(db: AppDb, mint?:string) {
  const rows = asRows<Row>(
    await db.execute(sql`
 select c.mint,coalesce(t.symbol,c.symbol) symbol,t.name,t.image_url,
 coalesce(g.first_locked_at,c.first_locked_at,c.locked_at) locked,coalesce(g.first_entry_mcap_usd,c.first_entry_mcap_usd,case when not c.relock then c.entry_mcap_usd end) base,
 coalesce(g.first_entry_price_usd,case when not c.relock then c.entry_price_usd end) base_price,
 c.hit_2x_at,CASE WHEN ${sql.raw(quarantinedPeak("c"))} THEN NULL ELSE c.peak_mcap_usd END AS peak_mcap_usd,
 case when not c.relock then c.entry_liq_usd end lock_liq,case when not c.relock then c.entry_confidence end locked_score,
 case when t.score_breakdown->>'total'=t.score::text then t.score end token_score,
 t.last_checked_at,t.score_pending,t.confidence_pending,t.confidence is null and c.cur_confidence is not null book_fallback,
 coalesce(t.confidence,c.cur_confidence) confidence,t.first_seen_at,t.last_liq_usd,t.gmgn_at,jsonb_build_object('at',t.gmgn->'at','holderCount',t.gmgn->'holderCount','insiderRate',t.gmgn->'insiderRate','top10Rate',t.gmgn->'top10Rate') as ownership,
 t.mint_revoked,t.freeze_revoked,t.last_buys_h1,t.last_sells_h1,
 t.price_at,dn.status dn_status,dn.wallet_supply_pct,dn.safe_liquidity,q.mc,q.price,q.stamp,q.priority as quote_priority,s.twitter_url,s.website,s.telegram,
 d.social_score,d.fomo_score,d.manual_score,d.deepnets_intel_count,d.review_status,d.safety_checked,d.thesis_checked,d.social_checked,d.editor,d.updated_at,d.revision
 from conf80_locks c left join tokens t using(mint)
 left join conf80_lock_ledger g using(mint) left join token_socials s using(mint)
 left join keel_deepnets_reviews dn using(mint)
 left join desk_manual_inputs d using(mint)
 left join lateral (select * from (values (t.last_mcap_usd,t.last_price_usd,t.price_at,1),(c.cur_mcap_usd,c.cur_price_usd,NULL::timestamptz,2)) v(mc,price,stamp,priority) where mc>0 order by stamp desc nulls last,priority limit 1) q on true
 ${mint?sql`WHERE c.mint=${mint}`:sql``} order by locked desc,c.mint ${mint?sql`LIMIT 1`:sql``}`),
  );
  return rows.map((r): Token => ({
    mint: String(r.mint),
    symbol: str(r.symbol) || String(r.mint).slice(0, 6),
    name: str(r.name) ?? "",
    image: link(r.image_url),
    at: ms(r.locked)!,
    lock: n(r.base),
    priceAt: ms(r.stamp),
    dn: isDnStatus(r.dn_status)
      ? {
          status: r.dn_status,
          walletSupplyPct: n(r.wallet_supply_pct),
          safeLiquidity: bool(r.safe_liquidity),
        }
      : null,
    lockPrice: n(r.base_price),
    lockLiq: n(r.lock_liq),
    bookPeak: n(r.peak_mcap_usd),
    hitAt: ms(r.hit_2x_at),
    lockScore: n(r.locked_score),
    auto: n(r.confidence),
    tokenScore: n(r.token_score),
    scorePending: r.score_pending != null,
    confidencePending: r.confidence_pending != null,
    bookFallback: r.book_fallback === true,
    checkedAt: ms(r.last_checked_at),
    first: ms(r.first_seen_at),
    latest: {
      at: ms(r.stamp) ?? 0,
      mc: n(r.mc),
      price: n(r.price),
      liq: n(r.last_liq_usd),
      holders: current(r.ownership,r.gmgn_at).holders,
      buys: n(r.last_buys_h1),
      sells: n(r.last_sells_h1),
      source: n(r.quote_priority)===1?"token stored fields":n(r.quote_priority)===2?"lock book (undated)":"unknown",
    },
    mintOff: bool(r.mint_revoked),
    freezeOff: bool(r.freeze_revoked),
    top: current(r.ownership,r.gmgn_at).top10,
    bundle: null,
    dev: null,
    lp: null,
    safety: null,
    momentum: null,
    flow: null,
    smart: null,
    tracked: 0,
    sol: null,
    pressure: null,
    quality: null,
    growth: null,
    trail: [],
    x: link(r.twitter_url),
    site: link(r.website),
    telegram: link(r.telegram),
    review: {
      social: n(r.social_score),
      fomo: n(r.fomo_score),
      intel: n(r.deepnets_intel_count),
      manual: n(r.manual_score),
      status: (r.review_status ?? "Unreviewed") as Status,
      safetyChecked: r.safety_checked === true,
      thesisChecked: r.thesis_checked === true,
      socialChecked: r.social_checked === true,
      editor: str(r.editor) ?? "",
      revision: n(r.revision) ?? 0,
      updated: ms(r.updated_at),
    },
  }));
}

export async function enrich(db: AppDb, items: Token[], now: number, boundedDetail=false) {
  if (!items.length) return [];
  const rows = asRows<Row>(
    await db.execute(sql`
 select c.mint,fs.*,fc.fetched_at fomo_at,case when not c.relock then fc.body->'preLock' end window_info,${boundedDetail?sql`(select jsonb_agg(jsonb_build_object('at',x->'at','handle',x->'handle') order by ord) from (select x,ord from jsonb_array_elements(case when jsonb_typeof(fc.body->'items')='array' then fc.body->'items' else '[]'::jsonb end) with ordinality v(x,ord) order by ord LIMIT 501) bounded_items)`:sql`(select jsonb_agg(jsonb_build_object('at',x->'at','handle',x->'handle')) from jsonb_array_elements(case when jsonb_typeof(fc.body->'items')='array' then fc.body->'items' else '[]'::jsonb end) x)`} cached_items,
 sr.fetched_at x_at,ts.orders,ts.cto_at, snap.*,original.*,hist.series,flow.buys,flow.sol
 from conf80_locks c
 left join token_socials ts using(mint)
 left join fomo_cache fc on fc.mint='thesis2:'||c.mint and fc.body->>'v'='2' and fc.fetched_at<=now()
 left join lateral (select pre_lock_theses,pre_lock_authors,pre_lock_capped,captured_at from fomo_lock_snapshots where mint=c.mint and lock_at=coalesce(c.first_locked_at,c.locked_at) and captured_at<=now() order by captured_at desc limit 1) fs on true
 left join lateral (select fetched_at from social_reports where mint=c.mint and fetched_at<=now() and sources @> '[{"source":"X search (mint)","state":"ok"}]'::jsonb order by fetched_at desc limit 1) sr on true
 left join lateral (select fields#>>'{bundler_pct,v}' bundle, fields#>>'{dev_balance_pct,v}' dev,
 fields#>>'{lp_locked_pct,v}' lp,fields#>>'{top10_pct,v}' top10,fields#>>'{smart_count,v}' smart,
 fields#>>'{mint_revoked,v}' mr,fields#>>'{freeze_revoked,v}' fr,fields#>>'{holder_count,v}' holders,
 fields#>>'{buys_h1,v}' snap_buys,fields#>>'{sells_h1,v}' snap_sells,fields#>>'{liq_usd,v}' liq,fields#>>'{price_usd,v}' price, fields#>>'{mcap_usd,v}' mc,completed_at,
 keel_state#>>'{gmgn,safety}' safety,keel_state#>>'{gmgn,momentum}' momentum,keel_state#>>'{gmgn,flow}' flow_score
 from capture_snapshots where mint=c.mint and completed_at<=now() order by completed_at desc,id desc limit 1) snap on true
 left join lateral (select fields#>>'{lp_locked_pct,v}' lock_lp,completed_at lp_at from capture_snapshots where mint=c.mint and kind='lock' and completed_at<=now() order by completed_at,id limit 1) original on true
 left join lateral (select jsonb_agg(h order by observed_at desc,id desc) series from (
 select id,source,observed_at,holder_count,smart_degen_count,buy_pressure,metrics->>'swaps1h' swaps,metrics->>'botDegenRate' bots,
 bundler_rate,top10_rate,dev_hold_rate,safety,momentum,flow,mcap_usd from token_score_history
 where mint=c.mint and observed_at<=now() order by observed_at desc,id desc limit 32) h) hist on true
 left join lateral (${boundedDetail?sql`select null::int buys,null::float8 sol`:sql`select count(*)::int buys,case when count(*)=count(*) filter(where sol_delta<0) then coalesce(sum(-sol_delta),0) end sol from raw_events e join wallets w on w.address=e.wallet
 where e.mint=c.mint and not e.err and side='buy' and block_time between coalesce(c.first_locked_at,c.locked_at) and now()`}) flow on true
 where c.mint in (${sql.join(
   items.map((t) => sql`${t.mint}`),
   sql`,`,
 )})`),
  );
  const byMint = new Map(rows.map((r) => [r.mint, r]));
  return items.flatMap((t) => {
    const r = byMint.get(t.mint);
    if (!r) return [];
    const history = asJson<Row[]>(r.series) ?? [],
      h = history[0] ?? {};
    const bq = buyerQuality(
      history
        .filter((x) => x.source === "rank")
        .map((x) => ({
          at: ms(x.observed_at)!,
          holders: n(x.holder_count),
          smart: n(x.smart_degen_count),
          buy: n(x.buy_pressure),
          swaps: n(x.swaps),
          bots: n(x.bots),
          bundlers: n(x.bundler_rate),
          top10: n(x.top10_rate),
        })),
      now,
    );
    const latest = { ...t.latest };
    const captured = ms(r.completed_at) ?? 0;
    if (!latest.at && captured > latest.at && n(r.mc) != null) {
      latest.mc = n(r.mc);
      latest.at = captured;
      latest.price = n(r.price);
      latest.source = "snapshot";
    }
    if (latest.source === "snapshot") {
      latest.buys = n(r.snap_buys);
      latest.sells = n(r.snap_sells);
      latest.liq = n(r.liq) ?? latest.liq;
    }
    latest.liq = latest.liq ?? n(r.liq);
    const window = asJson<Row>(r.window_info);
    const cachedItems=asJson<Row[]>(r.cached_items) ?? [];
    const early = (boundedDetail?cachedItems.slice(0,500):cachedItems).filter(
      (x) => Number(x.at) <= t.at && Number(x.at) > t.at - 21600000,
    );
    const authors = new Set(
      early
        .map((x) => str(x.handle)?.trim().toLowerCase())
        .filter((x) => x && x !== "unknown"),
    );
    const paid = (asJson<Row[]>(r.orders) ?? [])
      .filter((o) => o.status === "approved" && Number(o.paymentTimestamp) > 0)
      .map((o) => Number(o.paymentTimestamp))
      .sort((a, b) => a - b);
    const flag = (v: unknown) =>
      v === "true" ? true : v === "false" ? false : null;
    return [
      {
        ...t,
        latest,
        rankHolders: n(history.find((v) => v.source === "rank")?.holder_count),
        xAt: ms(r.x_at),
        paidAt: paid[0] ?? null,
        ctoAt: ms(r.cto_at),
        fomo:
          n(r.pre_lock_theses) != null
            ? {
                source: "snapshot" as const,
                posts: n(r.pre_lock_theses),
                authors: n(r.pre_lock_authors),
                capped: r.pre_lock_capped === true,
                at: ms(r.captured_at)!,
              }
            : ms(r.fomo_at)
              ? {
                  source: "cache" as const,
                  posts: early.length || window ? early.length : null,
                  authors: authors.size,
                  capped:
                    (boundedDetail && cachedItems.length>500) ||
                    !window ||
                    window.more === true ||
                    Number(window.fetched) > early.length,
                  at: ms(r.fomo_at)!,
                }
              : null,
        mintOff: t.mintOff ?? flag(r.mr),
        freezeOff: t.freezeOff ?? flag(r.fr),
        top: t.top,
        bundle: n(r.bundle) ?? rate(h.bundler_rate),
        dev: n(r.dev) ?? rate(h.dev_hold_rate),
        lp: null,
        lockLp: n(r.lock_lp),
        lpAt: ms(r.lp_at),
        safety: n(h.safety) ?? n(r.safety),
        momentum: n(h.momentum) ?? n(r.momentum),
        flow: n(h.flow) ?? n(r.flow_score),
        smart: n(h.smart_degen_count) ?? n(r.smart),
        tracked: Number(r.buys),
        sol: n(r.sol),
        pressure: n(h.buy_pressure),
        quality: bq && !bq.stale ? bq.score : null,
        growth: bq && !bq.stale ? rate(bq.factors[0].value) : null,
        trail: history
          .slice(0, 16)
          .filter((x) => ms(x.observed_at)! >= t.at)
          .map((x) => n(x.mcap_usd))
          .filter((v): v is number => v != null)
          .reverse(),
      },
    ];
  });
}

// One outstanding promise per key per warm function. A failed read never poisons later requests.
const cache = new Map<string, { until: number; data: Promise<Token[]> }>();
export function invalidate() {
  cache.clear();
}
function read(key: string, loader: () => Promise<Token[]>) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.data;
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const data = loader().catch((e) => {
    if (cache.get(key)?.data === data) cache.delete(key);
    throw e;
  });
  cache.set(key, { until: Date.now() + 18000, data });
  return data;
}
export const allLocks = () => read("index", async () => index(await getDb()));
export async function locked(
  offset = 0,
  limit = 50,
  date = "",
  filter = "Everyone",
  order: Order = "at",
) {
  const all = await allLocks(),
    now = Date.now(),
    today = day(now);
  const selected = all
    .filter((t) => match(score(t), date, filter, now))
    .sort((a, b) => compare(score(a), score(b), order));
  const items = await read(
    [
      date,
      offset,
      limit,
      filter,
      order,
      selected
        .slice(offset, offset + limit)
        .map((t) => t.mint)
        .join(),
    ].join(":"),
    async () =>
      enrich(await getDb(), selected.slice(offset, offset + limit), now),
  );
  // A bounded vector lets the browser update the all-time median as page prices move.
  const active = new Set(items.map((t) => t.mint));
  const otherGains =
    all.length <= 1500
      ? all.filter((t) => !active.has(t.mint)).map((t) => score(t).gain)
      : null;
  return {
    items,
    now,
    otherGains,
    total: all.length,
    today: all.filter((t) => day(t.at) === today).length,
    matches: selected.length,
    summary: stats(all.map((t) => score(t))),
  };
}
export type PageData = Awaited<ReturnType<typeof locked>>;
