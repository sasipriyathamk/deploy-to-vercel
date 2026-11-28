-- Multi-source data capture: snapshots, per-source pulls (raw + parsed), once-per-token Helius traces.
-- Record/display only. Nothing here feeds scores or gates.
CREATE TABLE IF NOT EXISTS capture_snapshots (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  kind text NOT NULL,
  trigger_reason text,
  due_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  groups integer[] NOT NULL DEFAULT '{}',
  keel_state jsonb,
  fields jsonb,
  landed integer,
  missing integer,
  errors integer,
  na integer,
  total integer,
  disagreements integer
);
CREATE UNIQUE INDEX IF NOT EXISTS capture_snapshots_fixed_kind_uq ON capture_snapshots (mint, kind) WHERE kind IN ('discovery', 'lock', 'f15', 'f60', 'f360');
CREATE INDEX IF NOT EXISTS capture_snapshots_mint_idx ON capture_snapshots (mint, created_at);
CREATE INDEX IF NOT EXISTS capture_snapshots_due_idx ON capture_snapshots (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS capture_snapshots_created_idx ON capture_snapshots (created_at);

CREATE TABLE IF NOT EXISTS capture_sources (
  id bigserial PRIMARY KEY,
  snapshot_id bigint NOT NULL REFERENCES capture_snapshots(id) ON DELETE CASCADE,
  mint text NOT NULL,
  source text NOT NULL,
  status text NOT NULL,
  http_status integer,
  reason text,
  latency_ms integer,
  attempts integer NOT NULL DEFAULT 1,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  parsed jsonb,
  raw jsonb,
  UNIQUE (snapshot_id, source)
);
CREATE INDEX IF NOT EXISTS capture_sources_fetched_idx ON capture_sources (fetched_at);
CREATE INDEX IF NOT EXISTS capture_sources_source_idx ON capture_sources (source, fetched_at);

CREATE TABLE IF NOT EXISTS capture_once (
  mint text PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  reason text,
  calls integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  captured_at timestamptz,
  parsed jsonb,
  raw jsonb
);
CREATE INDEX IF NOT EXISTS capture_once_due_idx ON capture_once (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS capture_state (
  k text PRIMARY KEY,
  v text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
