-- Token-page AI (display only). Nothing here is read by confidence, locks, Intel, alerts or ingestion.
CREATE TABLE IF NOT EXISTS token_ai_story (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  model text NOT NULL,
  thesis_count integer NOT NULL DEFAULT 0,
  text text NOT NULL,
  prompt_tokens integer,
  completion_tokens integer,
  cost_usd double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS token_ai_story_mint_idx ON token_ai_story (mint, created_at DESC);
CREATE TABLE IF NOT EXISTS token_ai_verdict (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  model text NOT NULL,
  inputs_hash text NOT NULL,
  stance text NOT NULL,
  confidence integer,
  body jsonb NOT NULL,
  mcap_usd double precision,
  prompt_tokens integer,
  completion_tokens integer,
  cost_usd double precision,
  source text NOT NULL DEFAULT 'page',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS token_ai_verdict_mint_idx ON token_ai_verdict (mint, created_at DESC)
