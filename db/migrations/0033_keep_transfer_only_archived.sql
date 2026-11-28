-- Market volume revived five transfer-only tokens within a minute of the first archive. A token that only ever
-- arrived by transfer (no real buy) stays archived; reviveCandidates now skips it until a real buy exists.
UPDATE tokens t SET status = 'archived', archive_reason = 'transfer_only', archived_at = now()
WHERE t.transfer_discovered
  AND t.archive_reason = 'transfer_only'
  AND t.status IN ('candidate', 'watching')
  AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)
  AND NOT EXISTS (SELECT 1 FROM multi_intel m WHERE m.mint = t.mint)
  AND NOT EXISTS (SELECT 1 FROM raw_events r WHERE r.mint = t.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false));
