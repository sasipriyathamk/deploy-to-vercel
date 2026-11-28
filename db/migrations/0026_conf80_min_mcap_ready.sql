-- Conf80 $11K minimum entry MC as a waiting state, not a block (owner request 2026-11-28).
CREATE TABLE IF NOT EXISTS conf80_ready (
  mint text PRIMARY KEY,
  symbol text,
  ready_at timestamptz NOT NULL DEFAULT now(),
  ready_confidence integer,
  ready_mcap_usd double precision,
  reason text NOT NULL,
  last_mcap_usd double precision,
  last_eval_at timestamptz NOT NULL DEFAULT now(),
  passing boolean NOT NULL DEFAULT true,
  locked_at timestamptz
);
CREATE INDEX IF NOT EXISTS conf80_ready_waiting_idx ON conf80_ready (passing) WHERE locked_at IS NULL;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS ready_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS mcap_crossed_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS mcap_source text;
