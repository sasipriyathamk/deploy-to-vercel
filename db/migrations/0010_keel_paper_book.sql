-- Keel paper book (ported from omotrades-paper auto mode). Additive only: new kp_* tables.
CREATE TABLE IF NOT EXISTS kp_meta (
  k text PRIMARY KEY,
  v jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS kp_decisions (
  mint text PRIMARY KEY,
  symbol text,
  name text,
  passed_at timestamptz,
  decided_at timestamptz NOT NULL DEFAULT now(),
  age_h double precision,
  price_usd double precision,
  mcap_usd double precision,
  liq_usd double precision,
  confidence integer,
  score integer,
  action text NOT NULL,
  reason text NOT NULL
);
CREATE INDEX IF NOT EXISTS kp_decisions_decided_idx ON kp_decisions (decided_at DESC);
CREATE INDEX IF NOT EXISTS kp_decisions_action_idx ON kp_decisions (action, decided_at DESC);
CREATE TABLE IF NOT EXISTS kp_positions (
  mint text PRIMARY KEY,
  symbol text,
  status text NOT NULL DEFAULT 'open',
  opened_at timestamptz NOT NULL DEFAULT now(),
  entry_price double precision NOT NULL,
  entry_mcap double precision,
  tokens double precision NOT NULL,
  cost_usd double precision NOT NULL,
  fees_usd double precision NOT NULL DEFAULT 0,
  cur_price double precision,
  cur_mcap double precision,
  marked_at timestamptz,
  peak_price double precision,
  peak_at timestamptz,
  closed_at timestamptz,
  exit_price double precision,
  proceeds_usd double precision,
  realized_pnl_usd double precision,
  exit_reason text
);
CREATE TABLE IF NOT EXISTS kp_fills (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  mint text NOT NULL,
  symbol text,
  side text NOT NULL,
  usd_value double precision NOT NULL,
  token_amount double precision NOT NULL,
  price_usd double precision NOT NULL,
  fee_usd double precision NOT NULL,
  reason text
);
CREATE INDEX IF NOT EXISTS kp_fills_at_idx ON kp_fills (at DESC);
CREATE TABLE IF NOT EXISTS kp_capital_events (
  id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  amount double precision NOT NULL,
  reason text NOT NULL
)
