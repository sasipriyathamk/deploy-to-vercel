-- Additive evidence annotation, no historical lock or decision is rewritten.
CREATE TABLE IF NOT EXISTS conf80_lock_audit_flags (
 mint text NOT NULL,
 locked_at timestamptz NOT NULL,
 flag_code text NOT NULL,
 evidence_version text NOT NULL,
 snapshot_id bigint,
 marked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (mint, locked_at, flag_code, evidence_version)
);
-- Exact fixed audit window, exclude known downtime, bounded 500 rows > observed 243.
INSERT INTO conf80_lock_audit_flags(mint,locked_at,flag_code,evidence_version,snapshot_id)
SELECT l.mint,l.first_locked_at,'ENTRY_LIQ_MISSING','2026-12-31-v1',s.id
FROM conf80_lock_ledger l
JOIN LATERAL (
 SELECT id FROM capture_snapshots
 WHERE mint=l.mint AND kind='lock' AND decision->>'locked_at' IS NOT NULL
 AND abs(extract(epoch FROM ((decision->>'locked_at')::timestamptz-l.first_locked_at)))<0.001
 AND keel_state->>'liq_usd' IS NULL
 AND keel_state ? 'liq_usd'
 ORDER BY id LIMIT 1
) s ON true
WHERE l.first_locked_at>='2026-12-27 18:30:00+00'
 AND l.first_locked_at<'2026-12-31 08:08:00+00'
 AND NOT(l.first_locked_at>='2026-12-30 11:46:00+00' AND l.first_locked_at<'2026-12-31 07:30:00+00')
 AND l.first_liq_usd IS NULL
ORDER BY l.first_locked_at,l.mint LIMIT 500
ON CONFLICT DO NOTHING;
