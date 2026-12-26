-- Metadata only. Run alone in a short transaction with SET LOCAL lock_timeout = '1s'.
-- No defaults, validation scans, indexes or rewrites. Range is enforced by poolFacts.
ALTER TABLE public.tokens
  ADD COLUMN IF NOT EXISTS primary_lp_lock_pct double precision,
  ADD COLUMN IF NOT EXISTS primary_pool_address text,
  ADD COLUMN IF NOT EXISTS primary_lp_observed_at timestamptz;
