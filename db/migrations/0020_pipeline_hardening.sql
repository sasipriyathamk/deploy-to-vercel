ALTER TABLE wallets ADD COLUMN IF NOT EXISTS throttle_count integer NOT NULL DEFAULT 0;
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS last_throttled_at timestamptz;

ALTER TABLE tokens ADD COLUMN IF NOT EXISTS last_price_change_h1 double precision;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS pair_created_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS rug_insiders integer;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS top10_pct double precision;
