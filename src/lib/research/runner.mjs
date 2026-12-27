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

// Prioritize new locks, then rotate previously checked locks even after expiry.
// No HTTP requests and no extra work in the snapshot writer.
export const runnerSql = `
with todo as materialized (
 select c.mint,c.lock_id,c.locked_at,c.symbol
 from public.keel_candidates c left join public.keel_runner_shadow s using(mint,lock_id)
 where c.source='tracked' and c.locked_at between now()-interval '7 days' and now()
 and s.signal_at is null
 order by s.checked_at nulls first,c.locked_at desc,c.mint limit 12
)
select c.mint,c.lock_id::text id,c.symbol,
 json_build_object('at',extract(epoch from r.observed_at)*1000,'conf',r.confidence,
 'mom',r.momentum,'flow',r.buy_pressure,'price',r.price_usd,'mc',r.mcap_usd,
 'liq',r.liq_usd,'source','rank') rank,
 (select json_build_object('at',extract(epoch from h.observed_at)*1000,
 'price',snapshot->'price','mc',snapshot->'mc','liq',snapshot->'liq',
 'flow',(snapshot->>'flow')::float8/100,'source','memory')
 from public.keel_research_memory h where h.mint=c.mint and h.lock_id=c.lock_id
 and h.observed_at between now()-interval '10 minutes' and now()
 order by h.sample_no desc limit 1) memory,
 (select json_agg(json_build_array(extract(epoch from d.observed_at)*1000,d.price,d.mc,
 d.liq,d.buys,d.sells,d.vol5,d.vol60) order by d.observed_at)
 from (select * from public.diamond_market_samples p where p.mint=c.mint
 and p.observed_at between greatest(c.locked_at,now()-interval '6 hours') and now()
 order by p.observed_at desc limit 80) d) samples
from todo c left join lateral (
 select * from public.token_score_history t where t.mint=c.mint and t.source='rank'
 and t.observed_at between greatest(c.locked_at,now()-interval '25 minutes') and now()
 order by t.observed_at desc,t.id desc limit 1
) r on true`;

export function scanRunner(row, now) {
  const samples = row.samples ?? [];
  const [at,price,mc,liq,b,s,vol5,vol60] = samples.at(-1) ?? [];
  const diamond = { at,price,mc,liq,vol5,vol60,source:"diamond",
    flow:Number.isFinite(b) && Number.isFinite(s) && b+s>0 ? b/(b+s) : null };
  // Never mix price, cap and depth across providers or fall back past a thin quote.
  const q = [row.memory,diamond,row.rank].filter(x => x && valid(x.at) && x.at<=now &&
    now-x.at<=10*minute && valid(x.price) && Number.isFinite(x.liq) && Number.isFinite(x.mc))
    .sort((a,b)=>b.at-a.at)[0];
  const signal=runnerSignal(q,row.rank,samples,now);
  return {mint:row.mint,id:row.id,symbol:row.symbol,triggered:!!signal,
    evidence:signal ?? {source:q?.source,at:q?.at,wait:!q ? "No fresh market" :
      q.liq<policy.depth ? "Thin liquidity" : q.mc<policy.min || q.mc>policy.max ?
      "Outside entry band" : "No setup"}};
}

export const runnerSave = `insert into public.keel_runner_shadow as s(mint,lock_id,symbol,signal_at,evidence)
 select mint,id::bigint,symbol,case when triggered then now() end,evidence
 from jsonb_to_recordset($1::jsonb) as x(mint text,id text,symbol text,triggered boolean,evidence jsonb)
 on conflict(mint,lock_id) do update set checked_at=now(),signal_at=excluded.signal_at,evidence=excluded.evidence
 where s.signal_at is null returning 1`;

export async function scanRunners(query, now=Date.now) {
  const rows=await query(runnerSql);
  if (rows.length) await query(runnerSave,[JSON.stringify(rows.map(row=>scanRunner(row,now())))]);
}

// Reconstruct one synthetic entry from the next positive mark. No automatic sale.
export const runnerReport = `
with recent as materialized (
 select * from public.keel_runner_shadow where signal_at>=now()-interval '7 days'
 order by signal_at desc limit 40
)
select r.mint,r.symbol,r.lock_id::text id,r.signal_at,r.evidence,
 f.observed_at filled,f.price entry,m.observed_at marked,m.price latest,p.peak,p.trough
from recent r left join lateral (
 select price,observed_at from public.diamond_market_samples d where d.mint=r.mint
 and d.observed_at>r.signal_at and d.observed_at<=least(now(),r.signal_at+interval '10 minutes')
 and price>0 order by observed_at limit 1
) f on true left join lateral (
 select price,observed_at from public.diamond_market_samples d where d.mint=r.mint
 and d.observed_at between f.observed_at and now() and price>0 order by observed_at desc limit 1
) m on true left join lateral (
 select max(price) peak,min(price) trough from public.diamond_market_samples d where d.mint=r.mint
 and d.observed_at between f.observed_at and now() and price>0
) p on true order by r.signal_at desc`;
