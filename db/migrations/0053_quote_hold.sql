-- An absurd one-tick price or market cap is remembered here until the next reading agrees.
-- tokens.last_price_usd / last_mcap_usd stay on the last accepted print, so peaks cannot follow the spike.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS quote_hold_price_usd double precision;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS quote_hold_mcap_usd double precision;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS quote_hold_at timestamptz;
