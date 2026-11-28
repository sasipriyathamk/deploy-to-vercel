-- Record-only decision trail: why a token locked (each check, value, threshold) and when/why it became A+.
ALTER TABLE capture_snapshots ADD COLUMN IF NOT EXISTS decision jsonb;
ALTER TABLE a_plus_evals ADD COLUMN IF NOT EXISTS qualified_path text;
ALTER TABLE a_plus_evals ADD COLUMN IF NOT EXISTS qualified_metrics jsonb;
