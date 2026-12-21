-- Extend only the supplemental provider quota and provenance.
ALTER TABLE keel_pump_thesis_attempts DROP CONSTRAINT IF EXISTS keel_pump_thesis_attempts_slot_check;
ALTER TABLE keel_pump_thesis_attempts ADD CONSTRAINT keel_pump_thesis_attempts_slot_check CHECK (slot BETWEEN 1 AND 100);
ALTER TABLE keel_pump_thesis_attempts ADD COLUMN IF NOT EXISTS trigger_kind text NOT NULL DEFAULT 'manual';
ALTER TABLE keel_pump_thesis_attempts ADD COLUMN IF NOT EXISTS trigger_at timestamptz;
CREATE INDEX IF NOT EXISTS keel_pump_thesis_success_idx ON keel_pump_thesis_attempts(mint,completed_at DESC) WHERE status='ok';
