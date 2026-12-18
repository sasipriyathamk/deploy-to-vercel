-- One operator-requested capture per mint, separate from immutable manual reviews.
CREATE TABLE IF NOT EXISTS deepnets_capture_jobs (
 mint text PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
 state text NOT NULL CHECK (state IN ('queued','running','draft','failed','saved')),
 requested_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 lease uuid,
 lease_until timestamptz,
 result jsonb,
 failure text
);
CREATE INDEX IF NOT EXISTS deepnets_capture_queue_idx ON deepnets_capture_jobs (state, requested_at);
