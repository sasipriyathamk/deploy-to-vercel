CREATE TABLE IF NOT EXISTS confidence_entries (
  mint text PRIMARY KEY,
  observed_at timestamptz NOT NULL,
  confidence integer NOT NULL CHECK (confidence > 85),
  mcap_usd double precision,
  price_usd double precision,
  symbol text,
  name text
);
CREATE INDEX IF NOT EXISTS token_score_history_high_conf_idx
  ON token_score_history (mint, observed_at, id) WHERE confidence > 85;
