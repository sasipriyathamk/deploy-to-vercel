-- Additive prospective collection, separate from both frozen scoring cohorts.
CREATE TABLE IF NOT EXISTS bq_research_locks (
  mint text PRIMARY KEY, locked_at timestamptz NOT NULL, entry_mc float8 NOT NULL,
  entry_price float8, entry_liq float8, confidence int, first_seen_at timestamptz,
  wallet_buys int NOT NULL DEFAULT 0, wallet_sells int NOT NULL DEFAULT 0, unique_buyers int NOT NULL DEFAULT 0,
  sol_buy float8, sol_sell float8,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS bq_research_receipts (
  event_id bigint PRIMARY KEY, mint text NOT NULL, source text NOT NULL,
  observed_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  evidence jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS bq_research_receipts_lookup ON bq_research_receipts(mint,source,observed_at);
CREATE TABLE IF NOT EXISTS bq_research_quotes (
  mint text NOT NULL, observed_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text NOT NULL, evidence jsonb NOT NULL, PRIMARY KEY(mint,observed_at,source)
);
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS research_parsed_at timestamptz;
