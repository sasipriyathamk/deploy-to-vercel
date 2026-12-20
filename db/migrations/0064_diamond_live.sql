-- Latest coherent provider observation; sampled history remains append-only.
CREATE TABLE IF NOT EXISTS diamond_latest_quotes (
 mint text PRIMARY KEY, observed_at timestamptz NOT NULL, mc float8 NOT NULL CHECK(mc>0),
 price float8 NOT NULL CHECK(price>0), liq float8, vol5 float8, vol60 float8, buys int, sells int,
 source text NOT NULL, dex text, socials jsonb
);
CREATE TABLE IF NOT EXISTS diamond_capture_status (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), attempted_at timestamptz NOT NULL,
 completed_at timestamptz, saved int, followed int, error_code text
);
CREATE INDEX IF NOT EXISTS diamond_events_lock_idx ON diamond_events(mint,observed_at) WHERE kind='Lock';
