-- Live prices + OHLCV-based peaks (owner request 2026-11-28): the peak comes from GeckoTerminal candle highs,
-- not 15-minute point samples. price_tracker keeps the pool, how far candles have been read, and the running high.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS price_at timestamptz;
CREATE TABLE IF NOT EXISTS price_tracker (
  mint text PRIMARY KEY,
  pool_address text,
  status text NOT NULL DEFAULT 'new',
  last_candle_at timestamptz,
  high_usd double precision,
  high_at timestamptz,
  lock_high_usd double precision,
  lock_high_at timestamptz,
  ohlcv_checked_at timestamptz,
  next_try_at timestamptz,
  fail_count integer NOT NULL DEFAULT 0,
  note text,
  candles_read integer NOT NULL DEFAULT 0
);
