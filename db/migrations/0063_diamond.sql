-- Append-only evidence. A replay cannot be promoted to a prospective observation.
CREATE TABLE IF NOT EXISTS diamond_events (
 mint text NOT NULL, symbol text NOT NULL, kind text NOT NULL,
 observed_at timestamptz NOT NULL, captured_at timestamptz NOT NULL DEFAULT now(),
 snapshot jsonb NOT NULL, reason text NOT NULL, prospective boolean NOT NULL,
 entry_mc double precision NOT NULL CHECK (entry_mc > 0),
 first_mc double precision NOT NULL CHECK (first_mc > 0),
 PRIMARY KEY (mint,kind,observed_at)
);
CREATE INDEX IF NOT EXISTS diamond_capture_idx ON diamond_events(captured_at DESC, mint) WHERE prospective;
CREATE TABLE IF NOT EXISTS diamond_followup (
 mint text NOT NULL, observed_at timestamptz NOT NULL, mc double precision NOT NULL CHECK(mc>0),
 source text NOT NULL, PRIMARY KEY (mint,observed_at)
);
-- Compact sampled history for replays after the short Degen window.
CREATE TABLE IF NOT EXISTS diamond_market_samples (
 mint text NOT NULL, bucket bigint NOT NULL, observed_at timestamptz NOT NULL,
 mc float8 NOT NULL CHECK(mc>0), price float8, liq float8, vol5 float8, vol60 float8, buys int, sells int,
 PRIMARY KEY(mint,bucket)
);
CREATE INDEX IF NOT EXISTS diamond_market_latest_idx ON diamond_market_samples(mint,observed_at DESC);
CREATE INDEX IF NOT EXISTS diamond_followup_time_idx ON diamond_followup(observed_at);
