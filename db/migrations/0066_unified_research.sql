-- Research only: never writes confidence, vetoes, lock or PRO records.
CREATE TABLE IF NOT EXISTS keel_research_watch (
 mint text PRIMARY KEY, enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reference_at timestamptz NOT NULL, reference_mc float8, reference_confidence int,
 reference_source text NOT NULL, first_lock_present boolean NOT NULL,
 last_attempt_at timestamptz, last_success_at timestamptz, status text NOT NULL DEFAULT 'queued',
 thesis_count int, thesis_authors int, thesis_total int, newest_thesis_at timestamptz,
 research_note text
);
CREATE INDEX IF NOT EXISTS keel_research_watch_due ON keel_research_watch(last_attempt_at,enrolled_at);
CREATE TABLE IF NOT EXISTS keel_research_quotes (
 mint text NOT NULL, observed_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 mc float8 NOT NULL, price float8, liq float8, confidence int, locked boolean NOT NULL, veto_status text,
 PRIMARY KEY(mint,observed_at)
);
CREATE TABLE IF NOT EXISTS keel_research_theses (
 mint text NOT NULL, thesis_id text NOT NULL, published_at timestamptz NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(), evidence jsonb NOT NULL,
 PRIMARY KEY(mint,thesis_id)
);
CREATE TABLE IF NOT EXISTS keel_research_fomo_runs (
 mint text NOT NULL, attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL, fetched_at timestamptz, thesis_count int, total int, PRIMARY KEY(mint,attempted_at)
);
CREATE INDEX IF NOT EXISTS keel_research_fomo_runs_time ON keel_research_fomo_runs(attempted_at DESC);
