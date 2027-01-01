-- Expand the surface range without rewriting prior alerts.
ALTER TABLE keel_entry_signals_v1 DROP CONSTRAINT IF EXISTS keel_entry_signals_v1_surfaced_mc_check;
ALTER TABLE keel_entry_signals_v1 ADD CONSTRAINT keel_entry_signals_v1_surfaced_mc_check CHECK (surfaced_mc BETWEEN 11000 AND 15000000);
-- The guard serializes concurrent scans per mint, independent of the IST calendar date.
CREATE TABLE IF NOT EXISTS keel_entry_signal_guard (
 mint text PRIMARY KEY, last_surface_at timestamptz NOT NULL
);
INSERT INTO keel_entry_signal_guard(mint,last_surface_at)
 SELECT mint,max(surfaced_at) FROM keel_entry_signals_v1 GROUP BY mint
 ON CONFLICT(mint) DO NOTHING;
-- Compact direct pool evidence captured atomically with canonical light-price writes.
CREATE TABLE IF NOT EXISTS keel_entry_observations (
 mint text NOT NULL, observed_at timestamptz NOT NULL, pool text NOT NULL,
 receipt jsonb NOT NULL, checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 buys integer, sells integer, volume double precision,
 PRIMARY KEY(mint,observed_at,pool)
);
