-- Append-only provider attempts. Failed/uncertain charges count against the ceiling.
CREATE TABLE IF NOT EXISTS deepnets_api_budget_lock (id integer PRIMARY KEY);
INSERT INTO deepnets_api_budget_lock (id) VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS deepnets_api_attempts (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  endpoint text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  fetched_at timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ok','failed')),
  payload jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS deepnets_api_attempts_mint_endpoint ON deepnets_api_attempts (mint, endpoint, requested_at DESC);
CREATE INDEX IF NOT EXISTS deepnets_api_attempts_date ON deepnets_api_attempts (requested_at DESC);
