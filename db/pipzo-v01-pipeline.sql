-- Additive Pipzo V0.1 own-pipeline schema (never alters public.*)
CREATE TABLE IF NOT EXISTS pipzo.config (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Go-live cutoff: tokens count only if their first buy by an enabled selected wallet is at/after this.
INSERT INTO pipzo.config (key, value) VALUES ('start_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS pipzo.tokens (
  mint text PRIMARY KEY,
  symbol text,
  first_wallet text NOT NULL,
  first_buy_at timestamptz NOT NULL,
  first_buy_sol double precision,
  first_buy_mcap_usd double precision,
  first_buy_price_usd double precision,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  last_price_usd double precision,
  last_mcap_usd double precision,
  last_liq_usd double precision,
  price_at timestamptz,
  price_source text,
  market_receipt jsonb,
  entry_market_receipt jsonb,
  last_poll_at timestamptz,
  ready_at timestamptz,
  ready_reason text,
  holders_pending_at timestamptz,
  locked_at timestamptz,
  entry_mcap_usd double precision,
  entry_price_usd double precision,
  entry_liq_usd double precision,
  entry_confidence double precision,
  entry_momentum double precision,
  lock_mcap_source text,
  waited_lock boolean NOT NULL DEFAULT false,
  peak_mcap_usd double precision,
  peak_at timestamptz,
  hit_2x_at timestamptz,
  min_mcap_usd double precision,
  below_5k_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pipzo.tokens ADD COLUMN IF NOT EXISTS market_receipt jsonb;
ALTER TABLE pipzo.tokens ADD COLUMN IF NOT EXISTS entry_market_receipt jsonb;
CREATE INDEX IF NOT EXISTS idx_pipzo_tokens_first_buy ON pipzo.tokens (first_buy_at DESC);

CREATE TABLE IF NOT EXISTS pipzo.quotes (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  price_usd double precision,
  mcap_usd double precision,
  liq_usd double precision,
  source text
);
CREATE INDEX IF NOT EXISTS idx_pipzo_quotes_mint_at ON pipzo.quotes (mint, observed_at DESC);

CREATE TABLE IF NOT EXISTS pipzo.runs (
  id bigserial PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT now(),
  discovered int, polled int, dex_calls int, locked int, quotes_written int, ms int, note text
);
