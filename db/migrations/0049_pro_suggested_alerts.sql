-- First published reading is retained even if confidence drops before the next sweep.
CREATE TABLE IF NOT EXISTS pro_confidence_readings (
  mint text PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  confidence integer NOT NULL CHECK (confidence BETWEEN 91 AND 100),
  mcap double precision,
  snapshot jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS pro_confidence_readings_at_idx ON pro_confidence_readings (at DESC, mint);

CREATE TABLE IF NOT EXISTS pro_suggested_alerts (
  mint text PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  entry_at timestamptz NOT NULL,
  confidence integer NOT NULL CHECK (confidence BETWEEN 91 AND 100),
  source text NOT NULL,
  rank integer NOT NULL,
  ref bigint NOT NULL,
  entry_mcap double precision,
  snapshot jsonb NOT NULL,
  peak_at timestamptz,
  peak_mcap double precision,
  latest_at timestamptz,
  latest_mcap double precision
);
CREATE INDEX IF NOT EXISTS pro_suggested_alerts_entry_idx ON pro_suggested_alerts (entry_at DESC, mint);

CREATE TABLE IF NOT EXISTS pro_alert_sweep (
  id integer PRIMARY KEY CHECK (id = 1),
  cursor_mint text NOT NULL DEFAULT ''
);
INSERT INTO pro_alert_sweep (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS pro_wallet_follow_mint_idx ON wallet_follow_tokens (mint)
  WHERE confidence > 90 OR sv_confidence > 90;
