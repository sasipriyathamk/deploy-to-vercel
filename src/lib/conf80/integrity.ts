// Exact mint + episode + erroneous observation. Never blacklist a mint or cap valid gains.
const artifacts = [
  ['84YPVYZNgKvp5cKTLZK2nZPoptGQXQuvKkdqzXnHpump', '2026-12-18 23:06:23.137183+00', '2026-12-20 20:30:18.154+00'],
  ['28XczUtv3RQzVoK55Vnhyceg9URVpTAeqz9RjUfmpump', '2026-12-18 07:23:35.343713+00', '2026-12-24 15:40:20.128+00'],
  ['EF228ijSZdSampJMvhLUiijJGP5PTH1Z17i71JR5pump', '2026-12-18 07:41:53.79331+00', '2026-12-26 03:40:31.792+00'],
  ['3imyW46ZTYeCzYgppZFuA3yErDtc49h3sGriWbhkpump', '2026-12-20 15:51:09.663321+00', '2026-12-21 13:40:16.162+00'],
] as const;

// Only internal SQL aliases are allowed. Nulls must never hide unrelated observations.
export function quarantinedPeak(alias: "c"|"p") {
  return "COALESCE((" + artifacts.map(([mint,lock,peak]) =>
    `(${alias}.mint='${mint}' AND ${alias}.locked_at='${lock}'::timestamptz AND ${alias}.peak_at='${peak}'::timestamptz)`
  ).join(" OR ") + "),false)";
}

export const atLockGMGN = "c.entry_gmgn_at BETWEEN c.locked_at - interval '15 minutes' AND c.locked_at";

// A+ evaluations are upserted. Never infer a historical false from missing evidence.
// Recover a prior positive only if its immutable first qualification is timestamped.
export const atLockPlus = `CASE
  WHEN e.evaluated_at BETWEEN c.locked_at - interval '15 minutes' AND c.locked_at THEN e.qualified
  WHEN e.first_qualified_at BETWEEN c.locked_at - interval '15 minutes' AND c.locked_at AND c.a_plus_at_lock IS TRUE THEN true
END`;

// Use stored history for later facts, never update the lock to complete it.
export const backfillJoin = `
 LEFT JOIN a_plus_evals e ON e.mint=c.mint
 LEFT JOIN LATERAL (
   SELECT h.observed_at,h.safety,h.momentum,h.flow
   FROM token_score_history h
   WHERE h.mint=c.mint AND h.observed_at>c.locked_at
     AND h.observed_at<=least(now(),c.locked_at+interval '15 minutes')
     AND h.safety IS NOT NULL AND c.entry_gmgn_at IS NULL
   ORDER BY h.observed_at,h.id LIMIT 1
 ) later ON true`;

export const postLockBackfill = `jsonb_strip_nulls(jsonb_build_object(
 'gmgn', CASE WHEN c.entry_gmgn_at > c.locked_at AND c.entry_gmgn_at<=now()
    THEN jsonb_build_object('observed_at',c.entry_gmgn_at,'safety',c.entry_safety,'momentum',c.entry_momentum,'flow',c.entry_flow)
    WHEN later.observed_at IS NOT NULL THEN to_jsonb(later) END,
 'a_plus', CASE WHEN e.evaluated_at>c.locked_at AND e.evaluated_at<=now()
    THEN jsonb_build_object('evaluated_at',e.evaluated_at,'qualified',e.qualified) END
))`;
