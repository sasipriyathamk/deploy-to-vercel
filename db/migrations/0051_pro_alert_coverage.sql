ALTER TABLE pro_confidence_readings DROP CONSTRAINT IF EXISTS pro_confidence_readings_confidence_check;
ALTER TABLE pro_confidence_readings ADD CONSTRAINT pro_confidence_readings_confidence_check CHECK (confidence BETWEEN 90 AND 100);
ALTER TABLE pro_suggested_alerts DROP CONSTRAINT IF EXISTS pro_suggested_alerts_confidence_check;
ALTER TABLE pro_suggested_alerts ADD CONSTRAINT pro_suggested_alerts_confidence_check CHECK (confidence BETWEEN 90 AND 100);

-- Intel, captures and wallet records can exist independently of the current token directory.
-- Preserve already indexed PRO alerts when their source rows age out or are purged.
ALTER TABLE pro_suggested_alerts DROP CONSTRAINT IF EXISTS pro_suggested_alerts_mint_fkey;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS symbol text;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS name text;

CREATE INDEX IF NOT EXISTS pro_score_history_qualifying_idx ON token_score_history (mint, observed_at) WHERE confidence BETWEEN 90 AND 100;
CREATE INDEX IF NOT EXISTS pro_checks_confidence_idx ON token_checks (mint, checked_at)
  WHERE payload ? 'confidence' OR payload->'token' ? 'confidence' OR payload->'snap' ? 'confidence';
CREATE INDEX IF NOT EXISTS pro_wallet_quotes_mint_idx ON wallet_follow_tokens (mint);
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS was_intel boolean NOT NULL DEFAULT false;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS had_snapshot boolean NOT NULL DEFAULT false;
ALTER TABLE pro_alert_sweep ADD COLUMN IF NOT EXISTS last_success_at timestamptz;
