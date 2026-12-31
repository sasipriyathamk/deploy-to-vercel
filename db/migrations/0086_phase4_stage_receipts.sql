-- Additive, offline Phase 4 candidate. Never prune these receipts.
CREATE TABLE IF NOT EXISTS keel_pipeline_stage_receipts (
  run_id bigint NOT NULL,
  stage smallint NOT NULL CHECK (stage BETWEEN 0 AND 4),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','blocked')),
  attempts integer NOT NULL DEFAULT 0,
  attempt_token text,
  run_after timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  lease_until timestamptz,
  result jsonb,
  error_code text,
  PRIMARY KEY (run_id,stage)
);
CREATE INDEX IF NOT EXISTS keel_pipeline_stage_active ON keel_pipeline_stage_receipts(run_id,stage,run_after) WHERE status IN ('pending','running');

-- Compact one-row-per-mint observation receipt; not a lock input.
CREATE TABLE IF NOT EXISTS keel_discovery_observations (
  mint text PRIMARY KEY,
  observed_at timestamptz NOT NULL DEFAULT now(),
  first_seen_at timestamptz,
  price_at timestamptz,
  first_seen_mcap_usd double precision,
  current_mcap_usd double precision,
  current_liq_usd double precision,
  held_mcap_usd double precision,
  sniper_hold boolean NOT NULL,
  token_status text NOT NULL,
  confidence integer,
  market_source text,
  quote_state text NOT NULL CHECK (quote_state IN ('missing','stale','present'))
);
