-- Append-only research AI attempts; no score, entry, alert or lock writes.
CREATE TABLE IF NOT EXISTS keel_research_ai_runs (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  evidence_as_of timestamptz NOT NULL,
  input_hash text NOT NULL,
  model text NOT NULL,
  evidence jsonb NOT NULL,
  result jsonb,
  status text NOT NULL DEFAULT 'pending',
  completed_at timestamptz,
  generation_id text,
  prompt_tokens int,
  completion_tokens int,
  cost_usd float8,
  retry_after timestamptz
);
CREATE INDEX IF NOT EXISTS keel_research_ai_mint_idx ON keel_research_ai_runs(mint,attempted_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS keel_research_ai_time_idx ON keel_research_ai_runs(attempted_at DESC);
