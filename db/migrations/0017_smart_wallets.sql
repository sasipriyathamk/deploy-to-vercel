CREATE TABLE IF NOT EXISTS smart_wallets (
  address text PRIMARY KEY,
  name text,
  twitter text,
  tags text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'smart',
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  seen_token_count integer NOT NULL DEFAULT 0,
  seen_mints text[] NOT NULL DEFAULT '{}',
  winrate_7d double precision,
  profit_7d double precision,
  pnl_7d double precision,
  buys_7d integer,
  sells_7d integer,
  tokens_7d integer,
  hold_7d double precision,
  winrate_30d double precision,
  profit_30d double precision,
  pnl_30d double precision,
  buys_30d integer,
  sells_30d integer,
  tokens_30d integer,
  hold_30d double precision,
  stats_updated_at timestamptz,
  stats_error text
);
CREATE INDEX IF NOT EXISTS smart_wallets_stale_idx ON smart_wallets (stats_updated_at NULLS FIRST, last_seen DESC);
CREATE INDEX IF NOT EXISTS smart_wallets_wr30_idx ON smart_wallets (winrate_30d DESC NULLS LAST)
