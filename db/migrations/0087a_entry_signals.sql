-- Independent paper observations. Existing locks, alerts and wallets are untouched.
CREATE TABLE IF NOT EXISTS keel_entry_signals_v1 (
  mint text NOT NULL,
  session_day date NOT NULL,
  surfaced_at timestamptz NOT NULL,
  quote_at timestamptz NOT NULL,
  surfaced_mc double precision NOT NULL CHECK (surfaced_mc BETWEEN 11000 AND 600000),
  score integer NOT NULL CHECK (score BETWEEN 80 AND 100),
  evidence jsonb NOT NULL,
  PRIMARY KEY(mint,session_day),
  CHECK (quote_at <= surfaced_at AND surfaced_at - quote_at <= interval '5 minutes')
);
CREATE INDEX IF NOT EXISTS keel_entry_signals_recent ON keel_entry_signals_v1(surfaced_at DESC);
