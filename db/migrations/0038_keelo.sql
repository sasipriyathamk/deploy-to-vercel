-- Keelo: an autonomous PAPER trader on top of Keel Intel. No wallets, no keys, no swaps: every fill is simulated at the
-- observed price with a fixed slippage. Cash is never stored; it is derived from keelo_trades (bankroll - buys + sells).
-- One position per mint ever (no re-entry). One trade per (position, kind), so a duplicate run can never sell twice.
CREATE TABLE IF NOT EXISTS keelo_watchlist (
  mint text PRIMARY KEY,
  status text NOT NULL DEFAULT 'watching',
  tier text NOT NULL,
  reason text NOT NULL,
  intel_entry_at timestamptz,
  intel_entry_mcap_usd double precision,
  ref_price_usd double precision,
  ref_mcap_usd double precision,
  ref_liq_usd double precision,
  low_price_usd double precision,
  high_price_usd double precision,
  last_price_usd double precision,
  last_mcap_usd double precision,
  last_seen_at timestamptz,
  checks integer NOT NULL DEFAULT 0,
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  closed_at timestamptz,
  close_reason text,
  CONSTRAINT keelo_watchlist_status_chk CHECK (status IN ('watching', 'bought', 'expired', 'skipped', 'broke_down'))
);
CREATE INDEX IF NOT EXISTS keelo_watchlist_status_idx ON keelo_watchlist (status, created_at DESC);
CREATE TABLE IF NOT EXISTS keelo_positions (
  id bigserial PRIMARY KEY,
  mint text NOT NULL UNIQUE,
  symbol text,
  tier text NOT NULL,
  entry_reason text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  close_reason text,
  cost_usd double precision NOT NULL,
  entry_price_usd double precision NOT NULL,
  entry_mcap_usd double precision,
  target_x double precision NOT NULL,
  qty_initial double precision NOT NULL,
  qty_open double precision NOT NULL,
  proceeds_usd double precision NOT NULL DEFAULT 0,
  peak_price_usd double precision NOT NULL,
  peak_mcap_usd double precision,
  tp1_done boolean NOT NULL DEFAULT false,
  tp2_done boolean NOT NULL DEFAULT false,
  last_price_usd double precision,
  last_mcap_usd double precision,
  last_liq_usd double precision,
  last_price_at timestamptz,
  missing_since timestamptz,
  CONSTRAINT keelo_positions_status_chk CHECK (status IN ('open', 'closed'))
);
CREATE INDEX IF NOT EXISTS keelo_positions_status_idx ON keelo_positions (status, opened_at DESC);
CREATE TABLE IF NOT EXISTS keelo_trades (
  id bigserial PRIMARY KEY,
  position_id bigint NOT NULL REFERENCES keelo_positions(id),
  mint text NOT NULL,
  side text NOT NULL,
  kind text NOT NULL,
  usd double precision NOT NULL,
  qty double precision NOT NULL,
  price_usd double precision NOT NULL,
  mcap_usd double precision,
  x double precision,
  reason text,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (position_id, kind),
  CONSTRAINT keelo_trades_side_chk CHECK (side IN ('buy', 'sell'))
);
CREATE INDEX IF NOT EXISTS keelo_trades_at_idx ON keelo_trades (at DESC);
CREATE TABLE IF NOT EXISTS keelo_runs (
  id bigserial PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS keelo_runs_started_idx ON keelo_runs (started_at DESC)
