-- Manual supplemental research only. Unique slots bound anonymous paid requests across instances.
CREATE TABLE IF NOT EXISTS keel_pump_thesis_attempts (
  day date NOT NULL,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 6),
  mint text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  cost text,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (day, slot),
  UNIQUE (day, mint)
);
CREATE INDEX IF NOT EXISTS keel_pump_thesis_mint_idx ON keel_pump_thesis_attempts(mint,attempted_at DESC);
