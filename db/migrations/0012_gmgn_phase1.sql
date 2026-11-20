-- Phase 1: GMGN fields + shadow sub-scores. Additive only: new tables and nullable columns.
CREATE TABLE IF NOT EXISTS gmgn_state (
  k text PRIMARY KEY,
  v text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS token_score_history (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL,
  confidence integer,
  safety integer,
  momentum integer,
  flow integer,
  price_usd double precision,
  mcap_usd double precision,
  liq_usd double precision,
  holder_count integer,
  bundler_rate double precision,
  insider_rate double precision,
  dev_hold_rate double precision,
  top10_rate double precision,
  rug_ratio double precision,
  smart_degen_count integer,
  renowned_count integer,
  change_5m double precision,
  change_1h double precision,
  buy_pressure double precision,
  vol_mcap double precision,
  metrics jsonb
);
CREATE INDEX IF NOT EXISTS token_score_history_mint_idx ON token_score_history (mint, observed_at DESC);
CREATE INDEX IF NOT EXISTS token_score_history_observed_idx ON token_score_history (observed_at DESC);
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS gmgn jsonb;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS gmgn_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS entry_safety integer;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS entry_momentum integer;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS entry_flow integer;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS entry_gmgn_at timestamptz
