import { RESEARCH_POLICY_VERSION } from "./version.mjs";
import { lockSourceSql } from "../intake.mjs";
import { marketChecks, policy, researchDepth } from "../rules.mjs";

const minute = 60000;
const finite = Number.isFinite;
const pct = (a,b) => finite(a) && finite(b) && b > 0 ? Math.round((a/b-1)*10000)/100 : null;

// Before Discovery, use the same lock-time provenance query as intake. Once
// ingested, the durable candidate status is authoritative, including terminal stops.
export const watchSql = `
with recent as (
  select mint,locked_at,symbol,entry_price_usd,entry_liq_usd,
    (extract(epoch from locked_at)*1000000)::bigint lock_id
  from public.conf80_locks where locked_at > now()-interval '90 minutes'
    and locked_at<=now()
)
select u.mint,u.symbol,u.lock_id::text id,u.entry_price_usd price,u.entry_liq_usd liq,
  c.last_reason reason,m.sample_no,m.snapshot,m.observed_at
from recent u
left join public.keel_candidates c using(mint,lock_id)
left join lateral (
  select sample_no,next_due,snapshot,observed_at from public.keel_research_memory h
  where h.mint=u.mint and h.lock_id=u.lock_id order by sample_no desc limit 1
) m on true
where (c.status in ('Queued','Wait') or c.mint is null)
  and coalesce(c.source,${lockSourceSql})='tracked'
  and (m.sample_no is null or m.next_due<=now())
order by m.next_due nulls first,u.locked_at,u.mint limit 12`;

export function observation(row, quote, at, failure) {
  const prev = row.snapshot;
  const q = quote?.mint === row.mint && quote.pair && finite(quote.price) && quote.price > 0 &&
    finite(quote.liq) && quote.liq >= 0 && !quote.used_cache ? quote : null;
  const comparable = q && prev?.pair === q.pair;
  const number = (row.sample_no ?? 0) + 1;
  const lock = Number(BigInt(row.id) / 1000n);
  const age = finite(q?.age) ? q.age : null;
  const flow = finite(q?.buys) && finite(q?.sells) && q.buys+q.sells > 0
    ? Math.round(10000*q.buys/(q.buys+q.sells))/100 : null;
  const peak = q ? Math.max(q.price, comparable ? prev.peak : 0) : null;
  const depthDelta = comparable ? pct(q.liq,prev.liq) : null;
  const volumeDelta = comparable ? pct(q.volume,prev.volume) : null;
  const improving = depthDelta > 0 && volumeDelta > 0 && flow > 50;
  const missing = !q || ![q.mc,q.age,q.change,q.hour,q.buys,q.sells,q.volume].every(finite);
  const blocker = !q ? failure || "No live pair" : missing ? "Incomplete quote"
    : marketChecks(q).find(c=>!c.pass)?.reason ?? "Market checks passed";
  const misses = missing ? (prev?.misses ?? 0)+1 : 0;
  let delay = 5;
  if (q && (q.liq < 5000 || q.mc < policy.min)) delay = number >= 2 ? null : 5;
  else if (missing) delay = misses === 1 ? 1 : 5;
  else if (age < 10) delay = Math.max(1,10-age);
  else if (q.mc > policy.max) delay = null;
  else if (improving) delay = 1;
  else if (row.reason?.startsWith("Score ")) delay = 2;
  else if (number === 1) delay = 1; // Establish a second observation before estimating direction.
  const due = delay && number < 24 && at + delay*minute < lock+90*minute ? at+delay*minute : null;
  const snapshot = {
    symbol: row.symbol, pair:q?.pair ?? null, price:q?.price ?? null, mc:q?.mc ?? null, liq:q?.liq ?? null,
    volume:q?.volume ?? null, age, flow, peak, misses, blocker, lastDecision:row.reason ?? null,
    previousBlocker:prev?.blocker ?? null,
    blockerSince:prev?.blocker===blocker && comparable ? prev.blockerSince : at,
    fromLockPct:pct(q?.price,Number(row.price)), depthFromLockPct:pct(q?.liq,Number(row.liq)),
    depthDelta, volumeDelta, flowDelta:comparable && finite(flow) && finite(prev.flow)
      ? Math.round((flow-prev.flow)*100)/100 : null,
    drawdownPct:pct(q?.price,peak), improvingStreak:improving ? (prev?.improvingStreak ?? 0)+1 : 0,
    primaryDepth:policy.depth, researchDepth, version:1, policy_version: RESEARCH_POLICY_VERSION,
  };
  return { mint:row.mint,lock_id:row.id,observed_at:new Date(at),next_due:due ? new Date(due) : null,
    sample_no:number,snapshot };
}

export async function watch({query,signal}, api, now=Date.now, frame={}) {
  const rows = await query(watchSql);
  if (!rows.length) return;
  const live = new Map();
  for (const {facts:q} of frame.log ?? []) {
    if (q?.source === "tracked" && !q.used_cache && q.pair && now() >= frame.at && now()-frame.at <= 15000)
      live.set(q.mint + ":" + q.lockId,q);
  }
  const ids = rows.filter(r=>!live.has(r.mint + ":" + r.id)).map(r=>r.mint);
  const diagnostics = {};
  signal.throwIfAborted();
  const quotes = ids.length ? await api.quotes(ids,diagnostics).catch(()=>({})) : {};
  signal.throwIfAborted();
  const at = now();
  const records = rows.filter(r=>at < Number(BigInt(r.id)/1000n)+90*minute).map(r=>observation(r,live.get(r.mint + ":" + r.id) ?? quotes[r.mint],at,diagnostics[r.mint]));
  if (!records.length) return;
  await query(`insert into public.keel_research_memory
    select * from jsonb_populate_recordset(null::public.keel_research_memory,$1::jsonb)
    on conflict do nothing returning 1`,[JSON.stringify(records)]);
}

export async function recentMemory(query) {
  return query(`select mint,lock_id::text,observed_at,next_due,sample_no,snapshot
    from public.keel_research_memory order by observed_at desc,mint limit 24`);
}
