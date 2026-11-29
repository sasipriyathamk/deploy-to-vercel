-- Keel Intel keeps only entries whose frozen Keel conf is >= 77. Older entries below that are soft-excluded:
-- the row stays (so the token never re-enters and its already-sent alert is never repeated), but it is hidden from
-- cards, stats, detail, live refresh and pending/watch.
ALTER TABLE intel_entries ADD COLUMN IF NOT EXISTS excluded_at timestamptz;
ALTER TABLE intel_entries ADD COLUMN IF NOT EXISTS excluded_reason text;
UPDATE intel_entries SET excluded_at = now(), excluded_reason = 'frozen conf below 77' WHERE excluded_at IS NULL AND (snapshot->>'conf')::numeric < 77;
