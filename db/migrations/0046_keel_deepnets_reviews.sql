-- Manual Deepnets reviews entered once by the owner. No FK, so a row survives a token purge.
CREATE TABLE IF NOT EXISTS keel_deepnets_reviews (
  mint text PRIMARY KEY,
  status text NOT NULL,
  wallet_supply_pct numeric,
  safe_liquidity boolean,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT keel_deepnets_reviews_status_chk CHECK (status IN ('clean', 'risky', 'dangerous'))
);
