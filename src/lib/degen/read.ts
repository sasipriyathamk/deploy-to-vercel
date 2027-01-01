import { dnScore } from "../desk/quality";
import { isDnStatus } from "../ui/deepnets";
import { latestQuote } from "./activity";
import { INTEL_FROZEN_CONF_OK } from "../intel/gate";
import { sql } from "drizzle-orm";
import { getDb, type AppDb } from "@/lib/db";
import { asRows, asNumber as n, asJson } from "@/lib/db/rows";
import { points } from "../desk/evidence";
import { ms, type Row } from "../desk/read";
import { observe, rank } from "./model";

export function checkPoints(rows: Row[], lock: number) {
  const seen = new Set<number>();
  return rows.flatMap((r) => {
    const at = ms(r.observed_at),
      stamp = ms(r.stamp),
      mc = n(r.mcap_usd);
    if (
      !at ||
      !stamp ||
      stamp <= lock ||
      stamp > at ||
      at - stamp > 90000 ||
      seen.has(stamp) ||
      mc == null ||
      mc <= 0
    )
      return [];
    seen.add(stamp);
    const volume5 = n(r.volume5),
      hour = n(r.volume60),
      buys = n(r.buys),
      sells = n(r.sells);
    const trades5 = buys != null && sells != null ? buys + sells : null;
    return [
      {
        at,
        mc,
        liq: n(r.liq_usd),
        source: "ingestion",
        volume5,
        trades5,
        pace:
          volume5 != null && hour && hour > 0 ? (12 * volume5) / hour : null,
        share: trades5 && buys != null ? buys / trades5 : null,
      },
    ];
  });
}
// A token page reads just its own first lock. Wider caps can use the
// observed path without entering the Degen cohort or its day statistics.
async function readLocks(db: AppDb, date: string, now: number, mint?: string) {
  const start = date + "T00:00:00+05:30";
  const eligible = mint ? sql`c.base>0` : sql`c.base>=11000 and c.base<80000`;
  const scope = mint
    ? sql`mint=${mint}`
    : sql`at_lock>=${start}::timestamptz and at_lock<${start}::timestamptz+interval '24 hours'`;
  const records = asRows<Row>(
    await db.execute(sql`
 with locks as (
 select coalesce(g.mint,c.mint) mint,c.symbol,c.mint is null archived,
 coalesce(g.first_locked_at,c.first_locked_at,c.locked_at) at_lock,
 coalesce(g.first_entry_mcap_usd,c.first_entry_mcap_usd,case when not c.relock then c.entry_mcap_usd end) base,
 coalesce(g.first_confidence,case when not c.relock then c.entry_confidence end) confidence,g.first_seen_at frozen_seen,
 coalesce(g.first_liq_usd,case when not c.relock then c.entry_liq_usd end) depth,
 c.cur_mcap_usd,c.last_updated_at,c.hit_2x_at from conf80_locks c
 ${mint ? sql`left join conf80_lock_ledger g using(mint) where c.mint=${mint}` : sql`full join conf80_lock_ledger g using(mint)`}
 ), selected as (
 select * from locks where ${scope}
 and at_lock<=${new Date(now).toISOString()}::timestamptz
 )
 select c.*,t.first_seen_at,prior.at prior_at,prior.liq prior_liq,prior.src prior_src,t.symbol ticker,t.name,t.image_url,t.confidence current_conf,t.price_at,t.last_mcap_usd,case when t.score_breakdown->>'total'=t.score::text then t.score end score,
 d.review_status,d.manual_score,d.fomo_score,d.deepnets_intel_count,dn.status dn_status,dn.wallet_supply_pct,dn.safe_liquidity,s.cto_at,s.orders,
 t.last_liq_usd,life.stage,l.price_at intel_price_at,l.mcap_usd intel_mc,l.liq_usd intel_depth,
 e.entry_at intel_at,e.snapshot->>'smart' smart,coalesce(e.snapshot->>'momentum',(select momentum::text from token_score_history where mint=c.mint and momentum is not null and observed_at<=now() order by observed_at desc limit 1)) momentum,e.snapshot->>'flow' flow,
 story.thesis_count story_count,story.saved_text,story.created_at story_at,
 case when jsonb_typeof(fc.body->'items')='array' then jsonb_array_length(fc.body->'items') end cached_count,fc.fetched_at cached_at,
 sr.fetched_at social,sr.heat social_heat,sr.ai_ok social_ai,sr.x_ok social_x,
 (select pre_lock_theses from fomo_lock_snapshots where mint=c.mint and lock_at=c.at_lock and captured_at<=now() and pre_lock_theses is not null order by captured_at desc limit 1) pre_posts,
 buys.demand,h.samples,cap.captures,checks.quotes
 from selected c left join tokens t using(mint)
 left join desk_manual_inputs d using(mint) left join keel_deepnets_reviews dn using(mint)
 left join token_socials s using(mint)
 left join lateral (select fetched_at,heat,ai is not null ai_ok,sources @> '[{"source":"X search (mint)","state":"ok"}]'::jsonb x_ok from social_reports where mint=c.mint and fetched_at<=now() order by fetched_at desc limit 1) sr on true
 left join token_lifecycle life using(mint)
 left join intel_live l using(mint)
 left join multi_intel m using(mint)
 left join intel_entries e on e.mint=c.mint and e.excluded_at is null and ${INTEL_FROZEN_CONF_OK} and (e.entry_source='lock' or m.wallet_count>=2)
 left join lateral (select thesis_count,created_at,${mint ? sql`left(text,360)` : sql`null::text`} saved_text
 from token_ai_story where mint=c.mint and created_at<=now() order by created_at desc limit 1) story on true
 left join fomo_cache fc on fc.mint='thesis2:'||c.mint and fc.body->>'v'='2' and fc.fetched_at<=now()
 left join lateral (select count(*)::int demand from raw_events e join wallets w on w.address=e.wallet
 where e.mint=c.mint and not e.err and e.side='buy' and e.block_time<=c.at_lock) buys on true
 left join lateral (
   select * from (
     select observed_at as at,liq_usd as liq,'score history' as src from token_score_history
     where mint=c.mint and observed_at between c.at_lock-interval '5 minutes' and c.at_lock and liq_usd>0
     union all
     select completed_at,(fields#>>'{liq_usd,v}')::float8,'capture'
     from capture_snapshots where mint=c.mint and completed_at between c.at_lock-interval '5 minutes' and c.at_lock
       and jsonb_typeof(fields#>'{liq_usd,v}')='number'
   ) depth_readings where liq>0 and c.depth is null and not c.archived and buys.demand>0 and ${eligible}
   order by at desc,src limit 1
 ) prior on true
 left join lateral (select jsonb_agg(jsonb_build_object('observed_at',observed_at,'source',source,'price_usd',price_usd,'mcap_usd',mcap_usd,'liq_usd',liq_usd,'pace',pace,'share',share,'volume5',volume5,'trades5',trades5) order by observed_at,source) samples
 from (
 select mint,observed_at,source,mcap_usd,liq_usd,null::float8 pace,null::float8 share,null::float8 volume5,null::integer trades5,price_usd from token_score_history
 union all select mint,recorded_at,'refresh',mc,liq,12*vol5/nullif(vol60,0),buys::float8/nullif(buys+sells,0),vol5,buys+sells,null::float8 from desk_evidence
 union all select mint,observed_at,'dex sample',mc,liq,12*vol5/nullif(vol60,0),buys::float8/nullif(buys+sells,0),vol5,buys+sells,price_usd from degen_samples
 ) a where a.mint=c.mint and observed_at>c.at_lock and observed_at<=c.at_lock+interval '8 hours' and mcap_usd>=0
 and ${eligible} and buys.demand>0 and not c.archived) h on true
 left join lateral (select jsonb_agg(jsonb_build_object('observed_at',completed_at,'source','capture '||kind,
 'mcap_usd',fields#>>'{mcap_usd,v}','liq_usd',fields#>>'{liq_usd,v}','kind',kind) order by completed_at,id) captures
 from capture_snapshots where mint=c.mint and completed_at between c.at_lock-interval '60 minutes' and c.at_lock+interval '8 hours'
 and ${eligible} and buys.demand>0 and not c.archived) cap on true
 left join lateral (select jsonb_agg(jsonb_build_object('observed_at',checked_at,'stamp',payload#>>'{snap,observedAt}',
 'source','ingestion','mcap_usd',payload#>>'{snap,mcapUsd}','liq_usd',payload#>>'{snap,liqUsd}',
 'volume5',payload#>>'{snap,volM5}','volume60',payload#>>'{snap,volH1}','buys',payload#>>'{snap,buysM5}','sells',payload#>>'{snap,sellsM5}') order by checked_at,id) quotes
 from token_checks where mint=c.mint and checked_at>c.at_lock and checked_at<=c.at_lock+interval '125 minutes'
 and payload#>>'{snap,source}'='dexscreener' and passed and ${eligible} and buys.demand>0 and not c.archived
 ) checks on true order by at_lock desc,c.mint`),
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
    if (!mint && (lock < 11000 || lock >= 80000)) {
      excluded.cap++;
      return [];
    }
    if (!n(r.demand)) {
      excluded.demand++;
      return [];
    }
    const captureRows = asJson<Row[]>(r.captures) ?? [];
    // A discovery snapshot that finished after the lock is a late pre-lock reading stamped at its
    // completion time; it must not act as a post-lock price (Thor: $5.5K discovery at +2 min).
    const captures = points(captureRows.filter((x) => x.kind !== "discovery"));
    const captureLiq = captureRows
      .map((x) => ({ at: ms(x.observed_at), liq: n(x.liq_usd) }))
      .filter((x): x is { at: number; liq: number } => x.at != null && x.liq != null && x.liq > 0);
    const entry = {
      at,
      lock,
      first: ms(r.frozen_seen) ?? ms(r.first_seen_at),
      confidence: n(r.confidence),
      liq: n(r.depth),
    };
    // Pre-graduation (bonding curve) locks often store no DEX liquidity. Fall back to the lock
    // snapshot's stored liquidity, else the nearest capture liquidity within 60 min before lock.
    if (entry.liq == null || entry.liq <= 0) {
      const lockSnap = captureRows.find((x) => x.kind === "lock" && (n(x.liq_usd) ?? 0) > 0);
      const before = captureLiq.filter((x) => x.at <= at).sort((a, b) => b.at - a.at)[0];
      entry.liq = lockSnap ? n(lockSnap.liq_usd) : (before?.liq ?? entry.liq);
    }
    const orders = asJson<Row[]>(r.orders);
    const paid = (Array.isArray(orders) ? orders : [])
      .filter((o) => o?.status === "approved")
      .map((o) => Number(o.paymentTimestamp))
      .filter((t) => Number.isFinite(t) && t > 0 && t <= now)
      .sort((a, b) => a - b)[0];
    const priorAt = ms(r.prior_at), priorLiq = n(r.prior_liq);
    const samples = asJson<Row[]>(r.samples) ?? [];
    const path = [...points(samples), ...captures, ...checkPoints(asJson<Row[]>(r.quotes) ?? [], at)];
    // Curve quotes carry no DEX liquidity. Borrow the nearest capture liquidity (within 15 min)
    // so depth comparisons work; prices are never changed.
    for (const p of path) {
      if (p.liq != null && p.liq > 0) continue;
      const near = captureLiq
        .filter((x) => Math.abs(x.at - p.at) <= 15 * 60000)
        .sort((a, b) => Math.abs(a.at - p.at) - Math.abs(b.at - p.at))[0];
      // Otherwise carry the latest capture liquidity recorded at or before this quote.
      const prev = captureLiq.filter((x) => x.at <= p.at).sort((a, b) => b.at - a.at)[0];
      if (near ?? prev) p.liq = (near ?? prev)!.liq;
    }
    const nextDepth = path.filter(p => p.at > at && p.at <= Math.min(now, at + 300000) && (p.liq ?? 0) > 0)
      .sort((a,b) => a.at - b.at)[0];
    const context = (label: string, time: number | null) =>
      time
        ? label +
          " · " +
          new Date(time + 19800000)
            .toISOString()
            .slice(5, 16)
            .replace("T", " ") +
          " IST"
        : null;

    return [
      {
        ...entry,
        mint: String(r.mint),
        symbol: String(r.ticker || r.symbol || String(r.mint).slice(0, 6)),
        name:typeof r.name==="string"?r.name:null,image_url:typeof r.image_url==="string"?r.image_url:null,
        demand: Number(r.demand),
        current: n(r.current_conf),
        token: n(r.score),
        ...latestQuote(
          [
            {
              mc: n(r.intel_mc),
              priceAt: ms(r.intel_price_at),
              depthNow: n(r.intel_depth),
              feed: "Keel Intel",
            },
            {
              mc: n(r.last_mcap_usd),
              priceAt: ms(r.price_at),
              depthNow: n(r.last_liq_usd),
              feed: "Keel",
            },
            ...(!ms(r.price_at) && !ms(r.intel_price_at)
              ? [
                  {
                    mc: n(r.cur_mcap_usd),
                    priceAt: ms(r.last_updated_at),
                    depthNow: null,
                    feed: "Book estimate",
                  },
                ]
              : []),
          ],
          now,
        ),
        dead: r.stage === "dead",
        intelAt: ms(r.intel_at),
        smart: n(r.smart),
        flow: n(r.flow),
        momentum: n(r.momentum),
        storyCount: n(r.story_count),
        savedStory:
          r.saved_text && ms(r.story_at)
            ? { text: String(r.saved_text), at: ms(r.story_at)! }
            : null,
        fomoScore: n(r.fomo_score),
        intelCount: n(r.deepnets_intel_count),
        fomoCount: n(r.cached_count) ?? n(r.pre_posts),
        review: String(r.review_status ?? "Unreviewed"),
        manual: n(r.manual_score),
        dnPoints: isDnStatus(r.dn_status)
          ? dnScore({
              status: r.dn_status,
              walletSupplyPct: n(r.wallet_supply_pct),
              safeLiquidity:
                typeof r.safe_liquidity === "boolean" ? r.safe_liquidity : null,
            })
          : null,
        dn: String(r.dn_status ?? "Unchecked"),
        catalysts: [
          ms(r.social) != null
            ? context("Social research", ms(r.social)) +
              " · heat " +
              n(r.social_heat) +
              (r.social_ai ? " · AI note ok" : " · AI note failed") +
              (r.social_x ? "" : " · X mint search failed, other sources used")
            : null,
          r.pre_posts != null ? "FOMO pre-lock · " + r.pre_posts : null,
          context("FOMO cache", ms(r.cached_at)),
          context("DEX paid", paid),
          context("CTO", ms(r.cto_at)),
        ].filter(Boolean),
        priorDepth: entry.liq == null && priorAt && priorLiq
          ? { at: priorAt, liq: priorLiq, source: String(r.prior_src),
              estimate: rank({ ...entry, liq: priorLiq }).score } : null,
        nextDepth: entry.liq == null && nextDepth
          ? { at: nextDepth.at, liq: nextDepth.liq } : null,
        priceCount: samples.filter(p => (n(p.price_usd) ?? 0) > 0 && (ms(p.observed_at) ?? Infinity) <= now).length,
        ...observe(
          entry,
          path,
          ms(r.hit_2x_at),
          now,
        ),
      },
    ];
  });
  return { rows, excluded, total: records.length, now, date };
}
export function cohort(db: AppDb, date: string, now: number) {
  return readLocks(db, date, now);
}

export async function readObservation(db: AppDb, mint: string, now: number) {
  const result = await readLocks(db, "", now, mint);
  const row = result.rows[0];
  if (!row)
    return {
      row: null,
      reason: result.excluded.demand
        ? "No tracked buy was recorded by the first lock."
        : "First-lock market cap unavailable.",
    };
  return { row, reason: null };
}

export type Data = Awaited<ReturnType<typeof cohort>>;
const cache = new Map<string, { until: number; data: Promise<Data> }>();
export function invalidateDegen() {
  cache.clear();
}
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
