// One selected book per lock. The two-key join matters for locks sharing a timestamp.
export const replaySql = `
with cohort as (
 select c.mint,c.lock_id,c.symbol,c.locked_at,c.status,
 l.entry_price_usd baseline,l.entry_mcap_usd mc,l.entry_momentum momentum,
 l.entry_confidence confidence,l.entry_safety safety,l.a_plus_at_lock plus
 from keel_candidates c left join conf80_locks l using(mint,locked_at)
 where c.source='tracked' and c.locked_at between now()-interval '7 days' and now()
 order by c.locked_at desc,c.mint limit 100
), events as materialized (
 select d->>'mint' mint,d#>>'{facts,lockId}' id,d->>'kind' kind,
 (d->>'at')::bigint t,d->>'openedAt' opened,d->>'reason' reason,
 d#>'{facts,price}' price,d#>'{facts,attempt}' attempt,d->'pnl' pnl
 from keel_cycles j cross join lateral jsonb_array_elements(j.decisions) d
 where ran_at>=now()-interval '7 days'
)
select c.mint,c.symbol,c.status,c.locked_at,c.baseline,c.mc,c.confidence,c.safety,c.momentum,c.plus,c.lock_id::text id,
 (select json_agg(json_build_array(t,kind,reason,price,attempt,pnl) order by t)
 from events e where e.mint=c.mint and (e.id=c.lock_id::text or
 (kind='Exit' and exists(select from events a where a.mint=c.mint and a.id=c.lock_id::text
 and a.kind='Open' and a.t::text=e.opened)))) trail,
 (select json_agg(json_build_array(observed_at,snapshot->'blocker',snapshot->'price',snapshot->'pair') order by observed_at)
 from keel_research_memory h where h.mint=c.mint and h.lock_id=c.lock_id and h.snapshot->>'policy_version'=$1) memory,
 (select json_build_array(completed_at,fields#>'{buys_m5,v}',fields#>'{sells_m5,v}',fields#>'{vol_m5,v}',
   s.kind,s.status,extract(epoch from c.locked_at-completed_at))
 from capture_snapshots s where s.mint=c.mint and completed_at<=c.locked_at order by completed_at desc,s.id desc limit 1) capture,
 (select json_object_agg(e.portfolio,json_build_object('status',e.status,'reason',e.reason,'pnl',e.pnl,
 'synthetic',e.is_synthetic_quote,'rejected',d.rejected_at,'anchor',d.anchor,'pool',d.pool,'marks',d.outcomes))
 from keel_research_episodes e left join keel_research_delayed d using(mint,lock_id,portfolio,policy_version)
 where e.mint=c.mint and e.lock_id=c.lock_id and e.policy_version=$1 and e.source='tracked') books
from cohort c order by locked_at desc,mint`;

export function replay(row, book, minutes, now) {
  const locked = Date.parse(row.locked_at);
  const trail = (row.trail || []).filter(([t]) => t>=locked && t<=now);
  const entry = trail.find(e=>e[1]==="Open");
  const exit = trail.find(e=>e[1]==="Exit" && entry && e[0]>=entry[0]);
  const checks = trail.filter(e=>e[1]!=="Exit");
  const primary = exit ? "Closed" : entry ? "Entered" : row.status==="Open" ? "Unresolved" : row.status;
  const episode = row.books?.[book];
  const target = Date.parse(episode?.rejected)+minutes*60000;
  const mark = episode?.marks?.[minutes];
  const deadline = target+(minutes>360?15:2)*60000;
  const valid = episode?.pool && episode.anchor>0 && mark?.status==="observed" &&
    mark.target===target && mark.deadline===deadline && mark.observed>=target &&
    mark.received>=mark.observed && mark.received<=Math.min(deadline,now) &&
    mark.received-mark.observed<=120000 && mark.price>0 && Number.isFinite(mark.return) &&
    Math.abs(mark.price/episode.anchor-1-mark.return)<1e-6;
  const result = valid ? mark.return : null;
  const state = !episode ? "No episode" : valid ? "Observed" : mark?.status==="observed" ? "Invalid" :
    mark?.status || (!Number.isFinite(target) ? "No anchor" : now>deadline ? "Unresolved" : "Pending");
  // Recovery is a market observation only. Never infer safety or entry from it.
  const memory = (row.memory || []).filter(m=>Date.parse(m[0])>=locked && Date.parse(m[0])<=Math.min(now,entry?.[0]??now));
  const clear = memory.find((m,i)=> i && m[3] && m[3]===memory[i-1][3] &&
    m[1]==="Market checks passed" && memory[i-1][1]!=="Market checks passed" && memory[i-1][2]>0);
  const next = clear && checks.find(e=>e[0]>=Date.parse(clear[0]));
  return {primary,entry,exit,checks,episode,result,state,clear,next,locked};
}

export function stats(values) {
  const v=values.filter(Number.isFinite).sort((a,b)=>b-a);
  const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
  return {n:v.length,mean:mean(v),trimmed:mean(v[0]>0?v.slice(1):v)};
}

// Same rejection horizon, different reference price. No executable fill inferred.
export function recoveryReturn({clear,episode,result}) {
  if(result===null || !clear || clear[3]!==episode.pool || !(clear[2]>0) ||
     Date.parse(clear[0])>Date.parse(episode.rejected)) return null;
  return episode.anchor*(1+result)/clear[2]-1;
}

// First sampled threshold, stopping at any coverage gap. Never interpolate a fill.
export function sampledExit(row, book, now) {
  let high = 1;
  for (const minutes of [15,60,360]) {
    const {result,state}=replay(row,book,minutes,now);
    if(result===null) return state==="Pending" || state==="No episode" ? state : "Unresolved";
    const ratio=1+result;
    high=Math.max(high,ratio);
    const signal=ratio<=0.8?"−20% stop":ratio>=2?"2× target":
      high>=1.4 && ratio<=high*0.75?"0.75× trail":minutes===360?"6h TTL":null;
    if(signal) return signal+" at "+minutes+"m sample";
  }
}

export function sampleLabel(n) {
  return "n = " + n + (n < 20 ? " · Exploratory" : "");
}

export function snapshotInfo(capture) {
  if (!capture) return null;
  const [, , , , kind, status, seconds] = capture;
  if (!Number.isFinite(seconds) || seconds < 0 || !kind || !status) return null;
  const age = seconds >= 86400 ? (seconds / 86400).toFixed(1) + "d" :
    seconds >= 3600 ? (seconds / 3600).toFixed(1) + "h" :
    seconds >= 60 ? Math.floor(seconds / 60) + "m" : Math.floor(seconds) + "s";
  return { kind, status, age, stale: seconds > 7200 };
}
