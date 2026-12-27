import { RESEARCH_POLICY_VERSION } from "./version.mjs";
// Reuse the 6D.1 implementation and its exact same-pool/time-window rules.
import { rejectedOutcomes } from "../../../scripts/agent-lab/outcomes.mjs";

const millis = value => value instanceof Date ? value.getTime() : Date.parse(value);

function outcomes(row, now, quote) {
  const at = millis(row.rejected_at);
  const episode = {
    mint: row.mint,
    lockId: row.lock_id,
    source: "tracked",
    pool: row.pool,
    recorded: [{ at, kind: "Rejected", reason: row.reason, price: row.anchor, pair: row.pool }],
    marks: quote
      ? [{ mint: quote.mint, pool: quote.pair, price: quote.price, observed: now, received: now }]
      : [],
  };
  const result = rejectedOutcomes({ episodes: [episode], asOf: now, includeAllReasons: true }).rows[0];
  if (!result) return null;
  const merged = { ...row.outcomes };
  let next = null;
  for (const [minutes, item] of Object.entries(result.outcomes)) {
    if (merged[minutes]) continue;
    if (item.status === "pending") {
      next ??= new Date(item.target).toISOString();
    } else merged[minutes] = { ...item, return: result.returns[minutes] };
  }
  return {
    next,
    merged,
    needsQuote: Object.values(result.outcomes).some(
      (item) => item.status === "pending" && item.target <= now,
    ),
  };
}
export async function queueRejections(query, episodes, q, at) {
  const records = [];
  for (const e of episodes) {
    const rejected = millis(e.rejection_at);
    if (e.policy_version !== RESEARCH_POLICY_VERSION || e.status !== "Rejected" || e.source !== "tracked" || rejected !== at) continue;
    const livePrice = !q.used_cache || ["dexscreener","geckoterminal"].includes(q.field_sources?.price);
    const validAnchor = q.mint === e.mint && q.pair && livePrice && Number.isFinite(q.price) && q.price > 0;
    const row = {
      mint: e.mint,
      lock_id: e.lock_id,
      portfolio: e.portfolio,
      policy_version: e.policy_version,
      reason: e.reason,
      pool: validAnchor ? q.pair : null,
      anchor: validAnchor ? q.price : null,
      rejected_at: e.rejection_at,
    };
    const result = outcomes(row, at);
    if (result) records.push({ ...row, next_due: result.next, outcomes: result.merged });
  }
  if (records.length)
    await query(
      `insert into public.keel_research_delayed
   select * from jsonb_populate_recordset(null::public.keel_research_delayed,$1::jsonb)
   on conflict do nothing returning 1`,
      [JSON.stringify(records)],
    );
}

// No contemporaneous quote exists for a timeout sweep. Record missing anchors explicitly.
export async function expireWaiting(query) {
  await query(`with expired as (
    update public.keel_research_episodes set status='Rejected',reason='Expired',
      checked_at=now(),rejection_at=now(),policy_version=$1
    where status='Wait' and source='tracked' and locked_at<=now()-interval '1 hour'
    returning mint,lock_id,portfolio,rejection_at,reason,policy_version
  )
  insert into public.keel_research_delayed(mint,lock_id,portfolio,rejected_at,reason,policy_version,outcomes)
    select mint,lock_id,portfolio,rejection_at,reason,policy_version,
      (select jsonb_object_agg(h::text,jsonb_build_object('status','missing_anchor','return',null))
       from unnest(array[15,60,360,1440,2880,4320,10080]) h)
    from expired on conflict do nothing returning 1`, [RESEARCH_POLICY_VERSION]);
}

export async function delayedCoverage(query) {
  const [coverage] = await query(`select count(*)::int rejected,count(d.mint)::int queued,
    count(*) filter(where d.mint is null)::int unqueued,
    count(*) filter(where d.mint is not null and d.anchor is null)::int missing_anchor,
    count(*) filter(where d.next_due<=now())::int due,
    count(*) filter(where d.next_due is null and d.anchor is not null)::int settled
    from public.keel_research_episodes e left join public.keel_research_delayed d
    using(mint,lock_id,portfolio) where e.status='Rejected' and e.source='tracked' and e.policy_version=$1`, [RESEARCH_POLICY_VERSION]);
  const horizons = await query(`select k::int minutes,v->>'status' status,count(*)::int n
    from public.keel_research_delayed cross join lateral jsonb_each(outcomes) o(k,v)
    where policy_version=$1 group by 1,2 order by 1,2`, [RESEARCH_POLICY_VERSION]);
  return { policy_version: RESEARCH_POLICY_VERSION, ...coverage, horizons };
}

export async function settleDelayed(query, api, now) {
  const due = await query(
    `select mint,lock_id::text,portfolio,rejected_at,reason,pool,anchor,outcomes
   from public.keel_research_delayed where next_due<=$1 order by next_due limit 24`,
    [new Date(now())],
  );
  if (!due.length) return;
  const ids = [...new Set(due.filter((row) => outcomes(row, now()).needsQuote).map((row) => row.mint))];
  const quotes = ids.length ? await api.quotes(ids).catch(() => ({})) : {};
  const changes = due.map((row) => {
    const result = outcomes(row, now(), quotes[row.mint]);
    return {
      mint: row.mint,
      lock_id: row.lock_id,
      portfolio: row.portfolio,
      outcomes: result.merged,
      next_due: result.next,
    };
  });
  await query(
    `update public.keel_research_delayed d set outcomes=x.outcomes,next_due=x.next_due
   from jsonb_populate_recordset(null::public.keel_research_delayed,$1::jsonb) x
   where d.mint=x.mint and d.lock_id=x.lock_id and d.portfolio=x.portfolio returning 1`,
    [JSON.stringify(changes)],
  );
}
