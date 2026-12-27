-- Nullable by design. Legacy evidence retains its original, unversioned provenance.
ALTER TABLE public.keel_research_episodes ADD COLUMN IF NOT EXISTS policy_version text;
ALTER TABLE public.keel_research_delayed ADD COLUMN IF NOT EXISTS policy_version text;

-- Optional observation-only history. One sample per lock across portfolios.
CREATE TABLE IF NOT EXISTS public.keel_research_memory (
  mint text NOT NULL,
  lock_id bigint NOT NULL,
  observed_at timestamptz NOT NULL,
  next_due timestamptz,
  sample_no smallint NOT NULL CHECK (sample_no BETWEEN 1 AND 24),
  snapshot jsonb NOT NULL,
  PRIMARY KEY(mint,lock_id,sample_no),
  CHECK (next_due IS NULL OR next_due > observed_at)
);
CREATE INDEX IF NOT EXISTS keel_memory_recent ON public.keel_research_memory(observed_at DESC);
