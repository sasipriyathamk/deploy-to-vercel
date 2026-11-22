-- Additive: tag Keel tokens that came from the wallet-follow survivor handoff. Nullable, nothing reads it for scoring.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS source_label text;
ALTER TABLE wallet_follow_tokens ADD COLUMN IF NOT EXISTS keel_handoff text;
ALTER TABLE wallet_follow_tokens ADD COLUMN IF NOT EXISTS keel_handoff_at timestamptz
