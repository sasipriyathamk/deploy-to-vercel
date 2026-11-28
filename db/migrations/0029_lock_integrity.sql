-- Lock integrity fixes (owner request 2026-11-28 "fix everything"). Additive only: no drops, every new column nullable or defaulted.
-- Reverse: DROP the added columns / conf80_lock_ledger; the *_bak_20261128 tables are untouched.

-- 1. Re-locks: a ledger that survives table rebuilds (never truncate it on a fresh start) + per-lock first-lock fields.
CREATE TABLE IF NOT EXISTS conf80_lock_ledger (
  mint text PRIMARY KEY,
  first_locked_at timestamptz NOT NULL,
  first_entry_mcap_usd double precision,
  first_entry_price_usd double precision,
  last_locked_at timestamptz,
  lock_count integer NOT NULL DEFAULT 1
);
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS first_locked_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS first_entry_mcap_usd double precision;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS relock boolean NOT NULL DEFAULT false;
-- 4/9. Tags frozen at lock time.
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS holders_unverified boolean NOT NULL DEFAULT false;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS pre_graduation boolean NOT NULL DEFAULT false;
-- 7. A+ as of the first evaluation at/after the lock (NULL = not evaluated yet).
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS a_plus_at_lock boolean;

INSERT INTO conf80_lock_ledger (mint, first_locked_at, first_entry_mcap_usd, first_entry_price_usd, last_locked_at)
SELECT mint, locked_at, entry_mcap_usd, entry_price_usd, locked_at FROM conf80_locks
ON CONFLICT (mint) DO NOTHING;
UPDATE conf80_locks SET first_locked_at = locked_at, first_entry_mcap_usd = entry_mcap_usd WHERE first_locked_at IS NULL;
UPDATE conf80_locks c SET pre_graduation = true FROM tokens t WHERE t.mint = c.mint AND t.graduated = false;
UPDATE conf80_locks c SET holders_unverified = true FROM tokens t WHERE t.mint = c.mint AND t.top10_pct IS NULL;
UPDATE conf80_locks c SET a_plus_at_lock = (e.first_qualified_at IS NOT NULL AND e.first_qualified_at <= c.locked_at + interval '5 minutes')
FROM a_plus_evals e WHERE e.mint = c.mint AND c.a_plus_at_lock IS NULL;
UPDATE conf80_locks SET a_plus_at_lock = false WHERE a_plus_at_lock IS NULL;

-- 3/4. Insider share of supply (RugCheck insiderNetworks), holder count, and when a FULL report last landed.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS insider_supply_pct double precision;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS total_holders integer;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS rug_full_at timestamptz;
ALTER TABLE conf80_ready ADD COLUMN IF NOT EXISTS holders_pending_at timestamptz;

-- 2. Alert delivery status. Existing rows predate tracking: treat as sent.
ALTER TABLE keel_notifications ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'sent';
ALTER TABLE keel_notifications ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 1;
ALTER TABLE keel_notifications ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE keel_notifications ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE keel_notifications ADD COLUMN IF NOT EXISTS sent_at timestamptz;
UPDATE keel_notifications SET sent_at = notified_at WHERE sent_at IS NULL AND status = 'sent';
-- Lock alerts are a new kind; every existing lock already had its keel80 push, so don't re-send them.
INSERT INTO keel_notifications (mint, kind, notified_at, status, sent_at)
SELECT mint, 'conf80_lock', locked_at, 'sent', locked_at FROM conf80_locks
ON CONFLICT (mint, kind) DO NOTHING;
-- A+ rows were lost in the rebuild; mark today's qualifiers as already handled so the deploy doesn't blast them.
INSERT INTO keel_notifications (mint, kind, notified_at, status, sent_at)
SELECT mint, 'a_plus', COALESCE(first_qualified_at, now()), 'sent', COALESCE(first_qualified_at, now()) FROM a_plus_evals WHERE first_qualified_at IS NOT NULL
ON CONFLICT (mint, kind) DO NOTHING;
