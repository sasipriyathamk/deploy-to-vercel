import { RESEARCH_POLICY_VERSION } from "./version.mjs";
// query(sql, params) returns an array of rows, like the agent's Neon adapter.
const table = "public.keel_research_episodes";
const fields = `mint lock_id locked_at portfolio source status reason checked_at entry_at exit_at
 entry_price exit_price entry_mc peak pnl execution_class out_amount price_impact_pct
 round_trip_impact_pct quote_source is_synthetic_quote jupiter_http_status jupiter_error_code
 entry_evidence mark_evidence exit_evidence field_sources used_cache cache_age_sec missing_fields score_card
 ai_verdict ai_status regime data_degraded rejection_at policy_version`.split(/\s+/);
const update = fields
  .slice(5)
  // Preserve entry provenance on later marks/exits, including legacy NULL.
  .map((k) => k === "policy_version"
    ? "policy_version=case when e.status='Open' then e.policy_version else excluded.policy_version end"
    : k + "=excluded." + k)
  .join(",");
const projection = "e.*, e.lock_id::text as lock_text,e.out_amount::text as raw_out";
function normalize({ lock_text, raw_out, ...row }) {
  return { ...row, lock_id: lock_text, out_amount: raw_out };
}
export async function readEpisodes(query, mint, lockId) {
  const rows = await query(
    `select ${projection} from ${table} e where mint=$1 and lock_id=$2 order by portfolio`,
    [mint, lockId],
  );
  return rows.map(normalize);
}
export async function readExposure(query, mint, at) {
  return query(
    `select portfolio,status,mint from ${table}
    where status='Open' or (mint=$1 and exit_at > $2::timestamptz - interval '24 hours' and exit_at <= $2)`,
    [mint, at],
  );
}
// One atomic batch. A repeated observation or stale worker cannot undo a fill.
export async function writeEpisodes(query, rows) {
  if (!rows.length) return;
  await query(
    `insert into ${table} as e (${fields.join(",")})
    select ${fields.join(",")} from jsonb_populate_recordset(null::${table},$1::jsonb)
    on conflict (mint,lock_id,portfolio) do update set ${update}
    where e.checked_at < excluded.checked_at and e.source=excluded.source
      and (e.status='Wait' or (e.status='Open' and excluded.status in ('Open','Closed')
        and e.entry_at=excluded.entry_at and e.entry_price=excluded.entry_price))
    returning (e.is_synthetic_quote and (e.entry_at=e.checked_at or e.exit_at=e.checked_at)) as synthetic`,
    [JSON.stringify(rows.map(row => ({ ...row, policy_version: RESEARCH_POLICY_VERSION })))],
  );
}
// Only quote-observed round trips are eligible for Phase 6F.
export async function verifiedClosed(query, since, limit = 100) {
  const rows = await query(
    `select ${projection} from ${table} e
  where checked_at >= $1 and status='Closed' and not is_synthetic_quote
  order by checked_at desc,mint,portfolio limit $2`,
    [since, Math.min(500, limit)],
  );
  return rows.map(normalize);
}

// Link only an exact 6D.1 rejection. A Research-only rejection may legitimately
// have no match in a Primary journal export. Never borrow another lock's path.
export function linkDelayedOutcomes(episodes, report) {
  const key = (mint, lock, at) => JSON.stringify([mint, String(lock), at]);
  const outcomes = new Map();
  if (report.basis !== "price_since_terminal_rejection") throw new Error("Wrong outcome basis");
  for (const row of report.rows) {
    const id = key(row.mint, row.lockId, row.at);
    if (outcomes.has(id)) throw new Error("Ambiguous delayed outcome");
    outcomes.set(id, row);
  }
  return episodes.map((e) => {
    const match =
      e.status === "Rejected" && e.source === "tracked" && e.rejection_at
        ? outcomes.get(key(e.mint, e.lock_id, new Date(e.rejection_at).getTime()))
        : null;
    return { ...e, delayed_outcomes: match && match.reason === e.reason ? match.outcomes : null };
  });
}
