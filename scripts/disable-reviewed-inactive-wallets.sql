-- Manual wallet maintenance (PostgreSQL), not a build-time migration.
-- Supply an independently reviewed list in the temporary table locally.
-- Never commit tracked wallet lists or transaction identifiers.
-- Run in one session. The default empty list is a no-op.
BEGIN;
CREATE TEMP TABLE reviewed_inactive_wallets (
  address text PRIMARY KEY
) ON COMMIT DROP;
-- Load the reviewed addresses here, out of band, before the UPDATE.
UPDATE wallets w
SET enabled = false
WHERE w.enabled = true
  AND EXISTS (SELECT 1 FROM reviewed_inactive_wallets c WHERE c.address = w.address)
  AND NOT EXISTS (
    SELECT 1 FROM raw_events r
    WHERE r.wallet = w.address
      AND r.side = 'buy'
      AND NOT coalesce(r.err, false)
      AND r.mint IS NOT NULL
  )
RETURNING w.address, w.label, w.enabled;
-- Review the returned rows before deciding to commit.
-- This template defaults to rollback; change only after review.
ROLLBACK;
