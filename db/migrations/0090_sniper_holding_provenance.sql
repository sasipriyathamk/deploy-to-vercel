ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_holding_observed_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_holding_slot bigint;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_holding_signature text;
