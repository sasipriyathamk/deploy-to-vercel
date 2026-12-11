CREATE TABLE IF NOT EXISTS bq_receipts (
  event_id bigint PRIMARY KEY,
  mint text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  evidence jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS bq_receipts_lookup ON bq_receipts(mint,received_at);
CREATE TABLE IF NOT EXISTS bq_cohorts (
  revision text PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS bq_frozen (
  revision text REFERENCES bq_cohorts,
  mint text NOT NULL,
  snapshot jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(revision,mint)
);
