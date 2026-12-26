ALTER TABLE public.tokens
  ADD COLUMN IF NOT EXISTS primary_lp_lock_pct double precision
    CHECK (primary_lp_lock_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS primary_pool_address text,
  ADD COLUMN IF NOT EXISTS primary_lp_observed_at timestamptz;
