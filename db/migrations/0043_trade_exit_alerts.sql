-- Tradeable-lock exit alerts (label plus alerts only: nothing here gates, skips or scores a lock).
-- One row per lock and exit kind (take_half, stop, trail, time_3h), unique on (mint, locked_at, kind) so each fires once.
-- mode: live = detected while the lock was being watched, catchup = already true when the lock was first evaluated (recorded, never pushed).
-- push_status: pending, sending, sent, failed, none (not pushed).
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS trade_watch_at timestamptz;
CREATE TABLE IF NOT EXISTS lock_exit_alerts (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  locked_at timestamptz NOT NULL,
  kind text NOT NULL,
  fired_at timestamptz NOT NULL DEFAULT now(),
  lock_mcap double precision,
  mcap_usd double precision,
  peak_mcap_usd double precision,
  multiple double precision,
  level_mcap double precision,
  mode text NOT NULL DEFAULT 'live',
  note text,
  push_status text NOT NULL DEFAULT 'none',
  push_attempts integer NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  pushed_at timestamptz,
  push_error text,
  CONSTRAINT lock_exit_alerts_kind_chk CHECK (kind IN ('take_half', 'stop', 'trail', 'time_3h')),
  CONSTRAINT lock_exit_alerts_uniq UNIQUE (mint, locked_at, kind)
);
CREATE INDEX IF NOT EXISTS lock_exit_alerts_fired_idx ON lock_exit_alerts (fired_at DESC);
CREATE INDEX IF NOT EXISTS lock_exit_alerts_push_idx ON lock_exit_alerts (push_status, fired_at)
