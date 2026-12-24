-- Additive Pipzo V0.1 schema (never alters public.* tables)
CREATE SCHEMA IF NOT EXISTS pipzo;

CREATE TABLE IF NOT EXISTS pipzo.selected_wallets (
  address text PRIMARY KEY,
  label text NOT NULL,
  notes text,
  enabled boolean NOT NULL DEFAULT true,
  added_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pipzo.ai_verdicts (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  trigger text NOT NULL DEFAULT 'initial',
  model text NOT NULL,
  verdict text NOT NULL,
  conviction integer,
  summary text NOT NULL,
  story_arc text,
  bull_points jsonb NOT NULL DEFAULT '[]'::jsonb,
  risk_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  next_watch text,
  snapshot_count integer NOT NULL DEFAULT 0,
  latest_snapshot_at timestamptz,
  mcap_at_verdict double precision,
  inputs_hash text NOT NULL,
  prompt_tokens integer,
  completion_tokens integer,
  cost_usd double precision,
  raw_json jsonb
);

CREATE INDEX IF NOT EXISTS idx_pipzo_ai_verdicts_mint_created
  ON pipzo.ai_verdicts (mint, created_at DESC);

INSERT INTO pipzo.selected_wallets (address, label, notes, enabled)
VALUES ('DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge', 'Main', 'Seeded default wallet for Pipzo V0.1', true)
ON CONFLICT (address) DO NOTHING;