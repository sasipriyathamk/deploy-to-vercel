-- Wallet-follow module. Additive only: three new tables, nothing existing is touched.
CREATE TABLE IF NOT EXISTS wallet_follow_wallets (
  address text PRIMARY KEY,
  label text,
  enabled boolean NOT NULL DEFAULT true,
  cursor_sig text,
  paused_until timestamptz,
  last_scan_at timestamptz,
  last_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO wallet_follow_wallets (address, label, enabled)
VALUES ('STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk', 'STorre bulk sniper', true)
ON CONFLICT (address) DO NOTHING;
CREATE TABLE IF NOT EXISTS wallet_follow_buys (
  signature text NOT NULL,
  wallet text NOT NULL,
  mint text NOT NULL,
  side text NOT NULL,
  sol double precision,
  usd double precision,
  token_amount double precision,
  price_usd double precision,
  block_time timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (signature, mint)
);
CREATE INDEX IF NOT EXISTS wallet_follow_buys_wm_idx ON wallet_follow_buys (wallet, mint, block_time);
CREATE INDEX IF NOT EXISTS wallet_follow_buys_time_idx ON wallet_follow_buys (block_time DESC);
CREATE TABLE IF NOT EXISTS wallet_follow_tokens (
  wallet text NOT NULL,
  mint text NOT NULL,
  symbol text,
  name text,
  first_buy_at timestamptz,
  first_buy_sol double precision,
  first_buy_usd double precision,
  total_buy_sol double precision,
  total_sell_sol double precision,
  buy_count integer NOT NULL DEFAULT 0,
  adds_ok integer NOT NULL DEFAULT 0,
  sell_count integer NOT NULL DEFAULT 0,
  bought_tokens double precision,
  sold_tokens double precision,
  last_buy_at timestamptz,
  last_sell_at timestamptz,
  entry_price_usd double precision,
  entry_mcap_usd double precision,
  current_mcap_usd double precision,
  peak_mcap_usd double precision,
  peak_at timestamptz,
  gain_pct double precision,
  peak_gain_pct double precision,
  drawdown_pct double precision,
  liq_usd double precision,
  holders integer,
  prev_holders integer,
  buys_m5 integer,
  dex_id text,
  stage text NOT NULL DEFAULT 'new',
  archived boolean NOT NULL DEFAULT false,
  reason text,
  labels jsonb,
  checks jsonb,
  confidence integer,
  safety integer,
  momentum integer,
  flow integer,
  candidate_at timestamptz,
  survivor boolean NOT NULL DEFAULT false,
  survivor_at timestamptz,
  sv_checked_at timestamptz,
  sv_gmgn_at timestamptz,
  sv_mcap_usd double precision,
  sv_peak_mcap_usd double precision,
  sv_gain_pct double precision,
  sv_liq_usd double precision,
  sv_buys_m5 integer,
  sv_confidence integer,
  sv_safety integer,
  sv_momentum integer,
  sv_flow integer,
  sv_labels jsonb,
  sv_reason text,
  checked_at timestamptz,
  market_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, mint)
);
CREATE INDEX IF NOT EXISTS wallet_follow_tokens_stage_idx ON wallet_follow_tokens (wallet, archived, stage);
CREATE INDEX IF NOT EXISTS wallet_follow_tokens_first_idx ON wallet_follow_tokens (first_buy_at DESC);
CREATE INDEX IF NOT EXISTS wallet_follow_tokens_sv_idx ON wallet_follow_tokens (survivor, sv_checked_at)
