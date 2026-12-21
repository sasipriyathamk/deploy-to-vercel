-- Supplemental research only: raise the durable shared IST-day limit.
ALTER TABLE keel_pump_thesis_attempts DROP CONSTRAINT IF EXISTS keel_pump_thesis_attempts_slot_check;
ALTER TABLE keel_pump_thesis_attempts ADD CONSTRAINT keel_pump_thesis_attempts_slot_check CHECK (slot BETWEEN 1 AND 300);
CREATE INDEX IF NOT EXISTS keel_pump_thesis_pending_idx ON keel_pump_thesis_attempts(attempted_at) WHERE status='pending';
