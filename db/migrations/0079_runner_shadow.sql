-- Optional synthetic study only. No dependency on Primary or the four books.
CREATE TABLE IF NOT EXISTS public.keel_runner_shadow (
  mint text NOT NULL, lock_id bigint NOT NULL, symbol text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  signal_at timestamptz, evidence jsonb NOT NULL,
  PRIMARY KEY(mint,lock_id)
);
CREATE INDEX IF NOT EXISTS keel_runner_signals ON public.keel_runner_shadow(signal_at DESC)
  WHERE signal_at IS NOT NULL;
