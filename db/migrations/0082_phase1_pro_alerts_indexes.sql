-- Additive index only; no data changes. See docs/pro-alert-sweep-indexes.md for live pre-build precautions.
-- Keep the predicate aligned with qualifyingConfidence and PRO_MIN_CONFIDENCE = 90.
CREATE INDEX IF NOT EXISTS pro_capture_qualifying_idx ON capture_snapshots (mint, completed_at, created_at)
 WHERE (COALESCE(CASE WHEN trim(both '"' from (keel_state->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (keel_state->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (decision->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (decision->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (fields->'confidence'->'v')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (fields->'confidence'->'v')::text)::numeric END)) BETWEEN 90 AND 100
  AND trunc(COALESCE(CASE WHEN trim(both '"' from (keel_state->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (keel_state->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (decision->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (decision->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (fields->'confidence'->'v')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (fields->'confidence'->'v')::text)::numeric END)) = (COALESCE(CASE WHEN trim(both '"' from (keel_state->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (keel_state->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (decision->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (decision->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (fields->'confidence'->'v')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (fields->'confidence'->'v')::text)::numeric END));
CREATE INDEX IF NOT EXISTS pro_market_check_qualifying_idx ON token_checks (mint, checked_at)
 WHERE (payload ? 'confidence' OR payload->'token' ? 'confidence' OR payload->'snap' ? 'confidence') AND (COALESCE(CASE WHEN trim(both '"' from (payload->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'token'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'token'->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'snap'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'snap'->'confidence')::text)::numeric END)) BETWEEN 90 AND 100
  AND trunc(COALESCE(CASE WHEN trim(both '"' from (payload->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'token'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'token'->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'snap'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'snap'->'confidence')::text)::numeric END)) = (COALESCE(CASE WHEN trim(both '"' from (payload->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'token'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'token'->'confidence')::text)::numeric END, CASE WHEN trim(both '"' from (payload->'snap'->'confidence')::text)
  ~ '^-?[0-9]{1,24}([.][0-9]{1,24})?([eE][+-]?[0-9]{1,2})?$'
  THEN trim(both '"' from (payload->'snap'->'confidence')::text)::numeric END));
