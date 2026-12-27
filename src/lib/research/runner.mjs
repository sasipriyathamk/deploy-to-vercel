import { opportunity } from "../forecast/opportunity.mjs";
import { lockSourceSql } from "../intake.mjs";
import { pairs } from "../providers.mjs";
import { policy } from "../rules.mjs";

const minute = 60000;
const valid = x => Number.isFinite(x) && x > 0;

// Synthetic research only. Never return a Primary verdict or mutate a book.
export function runnerSignal(q, rank, history, now) {
  if (!q || !valid(q.price) || !valid(q.liq) || !valid(q.mc) ||
      !valid(q.at) || now < q.at || now-q.at > 10*minute ||
      q.liq < policy.depth || q.mc < policy.min || q.mc > policy.max) return null;
  const r = rank && rank.at <= q.at && q.at-rank.at <= 15*minute ? rank : {};
  let high=0, low=null, waves=0, prior;
  for (const [at,price] of history) {
    if (!valid(price) || !valid(at) || at >= q.at || at <= prior?.at || q.at-at > 6*3600000) continue;
    if (prior && at-prior.at > 15*minute) { high=0; low=null; }
    if (low != null) {
      low=Math.min(low,price);
      if (price >= low*1.2) { waves++; high=price; low=null; }
    } else {
      high=Math.max(high,price);
      if (price <= high*.8) low=price;
    }
    prior={at,price};
  }
  const flow = Number.isFinite(q.flow) ? q.flow : null;
  const reasons=[];
  if (r.mom >= 80 && (flow >= .52 || r.conf >= 85)) reasons.push("Momentum");
  if (flow >= .58 && (q.vol5 > 0 && q.vol60 > 0 && q.vol5*12 >= q.vol60 ||
      prior && q.at-prior.at <= 15*minute && q.price >= prior.price*1.05)) reasons.push("Demand");
  if (low && q.at-prior.at <= 15*minute && q.price >= low*1.1 &&
      q.price > prior.price && (flow >= .52 || r.mom >= 65)) reasons.push("Recovery");
  return reasons.length ? { reasons, waves, flow, momentum:r.mom ?? null, confidence:r.conf ?? null,
    rankAt:r.at ?? null, source:q.source, at:q.at, price:q.price, liq:q.liq, mc:q.mc } : null;
}

// Reconstruct pre-intake provenance only when no authoritative candidate exists.
// No HTTP requests and no extra work in the snapshot writer.
export const runnerSql = `
with locks as (
 select u.mint,u.locked_at,u.symbol,(extract(epoch from u.locked_at)*1000000)::bigint lock_id
 from public.conf80_locks u
 where u.locked_at between now()-interval '7 days' and now()
), eligible as materialized (
 select mint,locked_at,symbol,lock_id,source as provenance,false as historical
 from public.keel_candidates where source in ('tracked','sniper_source')
 and locked_at between now()-interval '7 days' and now()
 union all
 select u.*,${lockSourceSql} as provenance,true as historical
 from locks u where not exists(select from public.keel_candidates c where c.mint=u.mint and c.lock_id=u.lock_id)
), pending as (
 select u.*,s.checked_at from eligible u
 left join public.keel_runner_shadow s using(mint,lock_id)
 where s.signal_at is null and u.provenance in ('tracked','sniper_source')
), todo as materialized (
 select u.* from pending u
 where exists(select from public.diamond_market_samples d where d.mint=u.mint
   and d.observed_at between greatest(u.locked_at,now()-interval '10 minutes') and now()
   and d.liq>=${policy.depth} and d.mc between ${policy.min} and ${policy.max})
 or exists(select from public.token_score_history t where t.mint=u.mint and t.source='rank'
   and t.observed_at between greatest(u.locked_at,now()-interval '10 minutes') and now()
   and t.liq_usd>=${policy.depth} and t.mcap_usd between ${policy.min} and ${policy.max})
 or exists(select from public.keel_research_memory h where h.mint=u.mint and h.lock_id=u.lock_id
   and h.observed_at between greatest(u.locked_at,now()-interval '10 minutes') and now())
 order by u.checked_at nulls first,u.locked_at desc,u.mint limit 36
)
select c.mint,c.lock_id::text id,c.symbol,c.historical,c.provenance,
 json_build_object('at',extract(epoch from r.observed_at)*1000,'conf',r.confidence,
 'vm',to_jsonb(r)->'vol_mcap','change',to_jsonb(r)->'change_1h','mom',r.momentum,'flow',r.buy_pressure,'price',r.price_usd,'mc',r.mcap_usd,
 'liq',r.liq_usd,'source','rank') rank,
 (select json_build_object('at',extract(epoch from h.observed_at)*1000,
 'price',snapshot->'price','mc',snapshot->'mc','liq',snapshot->'liq',
 'flow',(snapshot->>'flow')::float8/100,'source','memory')
 from public.keel_research_memory h where h.mint=c.mint and h.lock_id=c.lock_id
 and h.observed_at between greatest(c.locked_at,now()-interval '10 minutes') and now()
 order by h.sample_no desc limit 1) memory,
 (select json_agg(json_build_array(extract(epoch from d.observed_at)*1000,d.price) order by d.observed_at)
 from (select * from public.diamond_market_samples p where p.mint=c.mint
 and p.observed_at between greatest(c.locked_at,now()-interval '6 hours') and now()
 order by p.observed_at desc limit 80) d) samples,
 (select json_build_array(extract(epoch from d.observed_at)*1000,d.price,d.mc,d.liq,d.buys,d.sells,d.vol5,d.vol60)
 from public.diamond_market_samples d where d.mint=c.mint
 and d.observed_at between greatest(c.locked_at,now()-interval '10 minutes') and now()
 order by d.observed_at desc limit 1) market
from todo c left join lateral (
 select * from public.token_score_history t where t.mint=c.mint and t.source='rank'
 and t.observed_at between greatest(c.locked_at,now()-interval '25 minutes') and now()
 order by t.observed_at desc,t.id desc limit 1
) r on true`;

export function scanRunner(row, now) {
  const samples = row.samples ?? [];
  const [at,price,mc,liq,b,s,vol5,vol60] = row.market ?? samples.at(-1) ?? [];
  const diamond = { at,price,mc,liq,vol5,vol60,source:"diamond",
    flow:Number.isFinite(b) && Number.isFinite(s) && b+s>0 ? b/(b+s) : null };
  // Never mix price, cap and depth across providers or fall back past a thin quote.
  const q = [row.memory,diamond,row.rank].filter(x => x && valid(x.at) && x.at<=now &&
    now-x.at<=10*minute && valid(x.price) && Number.isFinite(x.liq) && Number.isFinite(x.mc))
    .sort((a,b)=>b.at-a.at)[0];
  const signal=runnerSignal(q,row.rank,samples,now);
  const r=row.rank;
  const forecast=signal && r?.at && r.at<=q.at
    ? opportunity([r.mc,r.liq,r.mom,r.flow,r.vm,r.change,r.conf],r.at,Number(row.id)/1000,now)
    : undefined;
  return {mint:row.mint,id:row.id,symbol:row.symbol,triggered:!!signal,
    evidence:{forecast,provenance:row.provenance,historical:row.historical, ...(signal ?? {source:q?.source,at:q?.at,wait:!q ? "No fresh market" :
      q.liq<policy.depth ? "Thin liquidity" : q.mc<policy.min || q.mc>policy.max ?
      "Outside entry band" : "No setup"})}};
}

export const runnerSave = `insert into public.keel_runner_shadow as s(mint,lock_id,symbol,signal_at,evidence)
 select mint,id::bigint,symbol,case when triggered and (evidence->>'at')::float8 >= extract(epoch from now()-interval '10 minutes')*1000 then now() end,evidence
 from jsonb_to_recordset($1::jsonb) as x(mint text,id text,symbol text,triggered boolean,evidence jsonb)
 on conflict(mint,lock_id) do update set checked_at=now(),signal_at=excluded.signal_at,evidence=excluded.evidence
 where s.signal_at is null returning 1`;


// One targeted follow-up quote for an unfilled diamond-triggered Runner signal inside
// the 10-minute fill window. Diamond samples older locks about hourly, so without this
// the signal often expires as missing. At most one attempt per (mint, lock_id): the
// attempt is stamped in evidence before the request, so errors or empty quotes never retry.
// Free DexScreener /tokens/v1 only, in 30-mint chunks. Price and mc come from the same pair.
export const diamondFillClaim = `update public.keel_runner_shadow s
 set evidence=s.evidence||jsonb_build_object('fillQuoteAttemptedAt',now())
 where s.signal_at is not null and not s.evidence ? 'entry'
 and s.evidence->>'source'='diamond' and not s.evidence ? 'fillQuoteAttemptedAt'
 and s.signal_at<=now()-interval '60 seconds'
 and s.signal_at>now()-interval '9 minutes 30 seconds'
 returning s.mint, s.lock_id::text id`;

// Negative millisecond buckets never collide with the live writer's non-negative
// period buckets (PK is mint,bucket), so an existing sample is never dropped or replaced.
export const diamondFillSave = `insert into public.diamond_market_samples
 (mint,bucket,observed_at,mc,price,liq,vol5,vol60,buys,sells)
 select q.mint,-(extract(epoch from clock_timestamp())*1000)::bigint,clock_timestamp(),
 q.mc,q.price,q.liq,null,q.vol60,q.buys,q.sells
 from jsonb_to_recordset($1::jsonb) as q(mint text,mc float8,price float8,liq float8,vol60 float8,buys int,sells int)
 where q.mc>0 and q.mc<'Infinity'::float8 and q.price>0 and q.price<'Infinity'::float8
 and exists(select from public.keel_runner_shadow r where r.mint=q.mint
   and r.signal_at>now()-interval '10 minutes' and not r.evidence ? 'entry')
 and octet_length($2::text)>=0
 on conflict do nothing returning mint`;

export async function diamondFillQuotes(query, fetchImpl=fetch) {
  const due = await query(diamondFillClaim);
  const mints = [...new Set((due ?? []).map(r => r.mint).filter(m => typeof m === "string" && m.length))];
  if (!mints.length) return 0;
  let written = 0;
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    let quotes = [], fetched = 0, text = "";
    try {
      const res = await fetchImpl("https://api.dexscreener.com/tokens/v1/solana/" + chunk.join(","), {
        signal: AbortSignal.timeout(3000), cache: "no-store",
      });
      if (!res.ok) throw Error("HTTP " + res.status);
      text = await res.text();
      fetched = Buffer.byteLength(text);
      const body = JSON.parse(text);
      const best = pairs(Array.isArray(body) ? body : body?.pairs);
      quotes = chunk.filter(m => best[m] && valid(best[m].price) && valid(best[m].mc))
        .map(m => ({ mint: m, price: best[m].price, mc: best[m].mc, liq: Number.isFinite(best[m].liq) ? best[m].liq : null,
          vol60: Number.isFinite(best[m].volume) ? best[m].volume : null,
          buys: Number.isInteger(best[m].buys) ? best[m].buys : null,
          sells: Number.isInteger(best[m].sells) ? best[m].sells : null }));
    } catch {
      quotes = [];
    }
    // The fetched payload rides along as an unused argument so the Research budget
    // meters the bytes fetched even when nothing is written.
    const rows = await query(diamondFillSave, [JSON.stringify(quotes), fetched > 200_000 ? "x".repeat(200_000) : text ?? ""]);
    written += rows?.length ?? 0;
  }
  return written;
}

export async function scanRunners(query, now=Date.now, fetchImpl=fetch) {
  await diamondFillQuotes(query, fetchImpl).catch(() => {});
  await query(settleRunners);
  const rows=await query(runnerSql);
  if (rows.length) await query(runnerSave,[JSON.stringify(rows.map(row=>scanRunner(row,now())))]);
}

// One historical price stream. Never substitute a lock price for an entry.
const prices = `
 select observed_at,price,'diamond' provider from public.diamond_market_samples where mint=r.mint
 union all select observed_at,price_usd,'rank' from public.token_score_history where mint=r.mint and source='rank'
 union all select observed_at,(snapshot->>'price')::float8,'memory'
 from public.keel_research_memory where mint=r.mint and lock_id=r.lock_id`;
// Freeze the first observed fill and first qualifying exit. Delayed ticks scan
// the intervening path rather than checking just the latest price.
export const settleRunners = `with due as materialized (
 select * from public.keel_runner_shadow where signal_at is not null
 and not evidence ? 'exit' and (evidence ? 'entry' or signal_at>now()-interval '1 hour')
 order by checked_at,mint,lock_id limit 36
), fills as materialized (
 select r.*,coalesce((evidence->>'entry')::float8,f.price) entry,
 coalesce((evidence->>'filled')::timestamptz,f.observed_at) filled,
 coalesce(evidence->>'fill_source',f.provider) fill_source
 from due r left join lateral (
  select * from (${prices}) d where not r.evidence ? 'entry'
   and observed_at>r.signal_at and observed_at<=least(now(),r.signal_at+interval '10 minutes')
   and price>0 and price<'Infinity'::float8 order by observed_at,provider limit 1
 ) f on true
), changes as (
 select r.mint,r.lock_id,jsonb_strip_nulls(jsonb_build_object(
 'entry',r.entry,'filled',r.filled,'fill_source',r.fill_source,
 'exit',x.price,'closed',x.observed_at,'exit_source',x.provider)) patch
 from fills r left join lateral (
  select * from (${prices}) d where observed_at>r.filled and observed_at<=now()
   and price>=2*r.entry and price<'Infinity'::float8 order by observed_at,provider limit 1
 ) x on true
)
update public.keel_runner_shadow s set checked_at=now(), evidence=s.evidence||c.patch
from changes c where c.mint=s.mint and c.lock_id=s.lock_id and not s.evidence ? 'exit'
returning 1`;

// Match market cap to the exact sampled provider and timestamp, never the signal.
const caps = `select observed_at,mc,'diamond' provider from public.diamond_market_samples where mint=r.mint
 union all select observed_at,mcap_usd,'rank' from public.token_score_history where mint=r.mint and source='rank'
 union all select observed_at,(snapshot->>'mc')::float8,'memory'
 from public.keel_research_memory where mint=r.mint and lock_id=r.lock_id`;

export const runnerReport = `
with recent as materialized (
 select * from (
   select *,row_number() over(partition by evidence->>'provenance' order by signal_at desc,mint) n,
   (evidence->>'filled')::timestamptz filled,(evidence->>'entry')::float8 entry,
   (evidence->>'closed')::timestamptz closed,(evidence->>'exit')::float8 exit_price,
   count(*) over cohort as signals,count(evidence->'entry') over cohort as entries,
   count(evidence->'exit') over cohort as wins,
   count(*) filter(where not evidence ? 'entry' and signal_at<=now()-interval '10 minutes') over cohort as missing
   from public.keel_runner_shadow where signal_at>=now()-interval '7 days'
   and mint<>'9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC'
   window cohort as (partition by evidence->>'provenance')
 ) ranked where n<=100
)
select r.mint,r.symbol,r.lock_id::text id,r.signal_at,r.evidence,r.evidence->>'provenance' as source,
 r.signals::int,r.entries::int,r.wins::int,r.missing::int,r.filled,r.entry,r.evidence->>'fill_source' fill_source,
 (select mc from (${caps}) c where observed_at=r.filled and provider=r.evidence->>'fill_source' limit 1) entry_mc,
 (select mc from (${caps}) c where observed_at=m.observed_at and provider=m.provider limit 1) latest_mc,
 r.closed,r.exit_price,m.provider mark_source,
 m.observed_at marked,m.price latest,p.after_count,p.after_peak,p.peak_at,
 (m.observed_at is null or m.observed_at<now()-interval '10 minutes') stale,
 greatest(p.peak,r.entry,r.exit_price) peak,least(p.trough,r.entry,r.exit_price) trough
from recent r left join lateral (
 select * from (${prices}) d where d.observed_at between r.filled and now()
 and price>0 and price<'Infinity'::float8 order by observed_at desc,provider limit 1
) m on true left join lateral (
 select max(price) peak,min(price) trough,
 (array_agg(observed_at order by price desc,observed_at))[1] peak_at,
 count(distinct observed_at) filter(where observed_at>r.closed)::int after_count,
 max(price) filter(where observed_at>r.closed) after_peak from (${prices}) d
 where d.observed_at between r.filled and now() and price>0 and price<'Infinity'::float8
) p on true order by r.signal_at desc`;

// The scanner overwrites waiting rows. These are current observations only.
export const runnerWaits = `
select mint, lock_id::text id, symbol, checked_at, evidence->>'provenance' as source,
 evidence->>'source' as provider, evidence->>'wait' as reason
from (
 select *,row_number() over(partition by evidence->>'provenance' order by checked_at desc,mint,lock_id) as rn
 from public.keel_runner_shadow where signal_at is null and checked_at >= now()-interval '1 hour'
 and evidence ? 'wait' and mint<>'9Dhqtqn6CbMobNBcEZVDD6MUNJjsxdx4RNrtKWAUSoLC'
) recent where rn<=25 order by checked_at desc`;
