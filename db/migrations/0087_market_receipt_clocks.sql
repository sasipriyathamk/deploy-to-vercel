-- Nullable additive receipt clocks only. No backfill: legacy clock provenance is unknown.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS market_receipt jsonb;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS mcap_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS first_seen_received_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS first_seen_quote_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS checkpoint_observations jsonb;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS current_receipt_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS peak_price_observed_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS peak_mcap_observed_at timestamptz;
-- Exact immutable entry data, compact single per lock; no historical reconstruction.
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS entry_market_receipt jsonb;

-- Legacy Pipzo V0.1 independently provisioned schema; fresh setup includes fields.
ALTER TABLE IF EXISTS pipzo.tokens ADD COLUMN IF NOT EXISTS market_receipt jsonb;
ALTER TABLE IF EXISTS pipzo.tokens ADD COLUMN IF NOT EXISTS entry_market_receipt jsonb;

-- Gain clock is basis-specific; latest market receipt may be a different field.
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS gain_observed_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS gain_basis text;
