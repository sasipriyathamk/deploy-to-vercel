// One bounded read shared by all Scan clients. Only lock-time fields and observer facts.
export const trajectorySql = `
with recent as (
 select mint,lock_id,locked_at,next_check,status,last_reason,last_cycle,symbol from public.keel_candidates
 where source='tracked' and locked_at>=now()-interval '24 hours'
 order by locked_at desc,mint limit 32
)
select c.mint,c.lock_id::text id,c.locked_at,c.next_check,c.status,c.symbol,c.last_reason,j.ran_at,
 (select json_build_array(e->'at',e#>'{facts,price}',e#>'{facts,mc}',e#>'{facts,attempt}') from jsonb_array_elements(j.decisions) e where e->>'mint'=c.mint and e#>>'{facts,lockId}'=c.lock_id::text limit 1) decision,
 l.entry_price_usd price,l.entry_mcap_usd mc,l.entry_liq_usd liq,
 (select json_agg(json_build_array(h.observed_at,h.snapshot->'fromLockPct',
 h.snapshot->'depthFromLockPct',h.snapshot->'volumeDelta',h.snapshot->'flow',
 h.snapshot->'flowDelta',h.snapshot->'blocker',h.snapshot->'previousBlocker',
 h.snapshot->'price',h.snapshot->'liq',h.snapshot->'volume') order by sample_no desc)
 from public.keel_research_memory h where h.mint=c.mint and h.lock_id=c.lock_id) history
from recent c left join public.keel_cycles j on j.id=c.last_cycle left join public.conf80_locks l on l.mint=c.mint and l.locked_at=c.locked_at order by c.next_check nulls last,c.locked_at desc`;

export function extension(price, baseline) {
  return Number(price)>0 && Number(baseline)>0 ? 100*(price/baseline-1) : null;
}

export function observe(row) {
  const [at, gain, depth, volume, flow, delta, blocker, previous, price, liq, vol] = row;
  const cleared = blocker === "Market checks passed" && previous &&
    previous !== blocker && delta != null ? previous : null;
  return { at, gain, depth, volume, flow, delta, blocker, cleared, price, liq, vol };
}

export function retryLabel(context, now) {
  if (context?.status !== "Wait" || !context?.next_check) return "";
  const seconds = Math.ceil((Date.parse(context.next_check)-now)/1000);
  if (!Number.isFinite(seconds)) return "";
  return seconds <= 0 ? "Due for recheck" :
    "Next eligible in " + Math.floor(seconds/60) + "m " + seconds%60 + "s";
}
