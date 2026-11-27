-- A+ Catalyst evaluations (pass/fail reasons + path + snapshot metrics).
-- Telegram fires at most once per mint via keel_notifications kind 'a_plus'.
-- backfilled_at gates historical locks so the first deploy does not flood Telegram.
CREATE TABLE IF NOT EXISTS a_plus_evals (
  mint text PRIMARY KEY,
  qualified boolean NOT NULL,
  path text,
  fail_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  first_qualified_at timestamptz,
  last_qualified_at timestamptz,
  alert_status text NOT NULL DEFAULT 'none'
);
CREATE INDEX IF NOT EXISTS a_plus_evals_qualified_idx ON a_plus_evals (qualified, evaluated_at DESC);

CREATE TABLE IF NOT EXISTS a_plus_state (
  id integer PRIMARY KEY CHECK (id = 1),
  backfilled_at timestamptz
);
INSERT INTO a_plus_state (id) VALUES (1) ON CONFLICT DO NOTHING;
