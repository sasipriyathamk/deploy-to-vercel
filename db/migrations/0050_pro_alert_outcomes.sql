-- Earliest observed exits under the PRO paper-trading rules.
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS target_at timestamptz;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS target_mcap double precision;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS stop_at timestamptz;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS stop_mcap double precision;
ALTER TABLE pro_suggested_alerts ADD COLUMN IF NOT EXISTS outcomes_checked_at timestamptz;
