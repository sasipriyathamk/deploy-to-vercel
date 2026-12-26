// Reuse the 6D.1 implementation and its exact same-pool/time-window rules.
import { rejectedOutcomes } from "../../../scripts/agent-lab/outcomes.mjs";

function outcomes(row, now, quote) {
  const at = Date.parse(row.rejected_at);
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
  const result = rejectedOutcomes({ episodes: [episode], asOf: now }).rows[0];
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
    if (e.status !== "Rejected" || e.source !== "tracked" || Date.parse(e.rejection_at) !== at) continue;
    const row = {
      mint: e.mint,
      lock_id: e.lock_id,
      portfolio: e.portfolio,
      reason: e.reason,
      pool: q.pair ?? null,
      anchor: q.price ?? null,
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
