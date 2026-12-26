-- Phase 1. Additive. No change to lock production or historical decisions.
CREATE INDEX IF NOT EXISTS conf80_agent_order ON public.conf80_locks(locked_at, mint) INCLUDE (symbol);

CREATE TABLE IF NOT EXISTS keel_intake_cursor (
  id integer PRIMARY KEY CHECK (id=1),
  start_at timestamptz NOT NULL,
  watermark timestamptz NOT NULL,
  last_mint text NOT NULL DEFAULT '',
  reconcile_at timestamptz NOT NULL,
  reconcile_mint text NOT NULL DEFAULT ''
);
-- No historical entries on rollout. Capture recent locks and all subsequent ones.
INSERT INTO keel_intake_cursor(id,start_at,watermark,reconcile_at)
SELECT 1,t,t,t FROM (SELECT now()-interval '1 hour' t) boot
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS keel_candidates (
  mint text NOT NULL, lock_id bigint NOT NULL, locked_at timestamptz NOT NULL,
  symbol text, source text NOT NULL, status text NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
  next_check timestamptz, last_reason text, last_code text, last_liq double precision,
  last_cycle uuid REFERENCES keel_cycles(id),
  PRIMARY KEY (mint,lock_id)
);
CREATE INDEX IF NOT EXISTS keel_candidates_due ON keel_candidates(next_check,locked_at,mint)
WHERE next_check IS NOT NULL;
