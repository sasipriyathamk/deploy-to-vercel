CREATE TABLE IF NOT EXISTS chanakya_deepnets (
  mint text PRIMARY KEY REFERENCES chanakya_entries(mint),
  attempted_at timestamptz NOT NULL,
  captured_at timestamptz,
  research jsonb,
  state text NOT NULL CHECK (state IN ('collecting', 'ready', 'unavailable'))
);
