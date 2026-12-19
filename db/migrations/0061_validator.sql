-- Separate validation audit; never feeds confidence, decisions or ingestion.
CREATE TABLE IF NOT EXISTS keel_validator_runs (
  id uuid PRIMARY KEY,
  bucket timestamptz NOT NULL UNIQUE,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  sample_mint text,
  paid_day date UNIQUE,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','complete','failed'))
);
CREATE TABLE IF NOT EXISTS keel_validator_checks (
  run_id uuid NOT NULL REFERENCES keel_validator_runs(id) ON DELETE CASCADE,
  check_id text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  source_at timestamptz,
  status text NOT NULL,
  http_status integer,
  duration_ms integer NOT NULL,
  findings jsonb NOT NULL,
  PRIMARY KEY (run_id, check_id)
);
CREATE INDEX IF NOT EXISTS keel_validator_checks_history ON keel_validator_checks(check_id, observed_at DESC);
