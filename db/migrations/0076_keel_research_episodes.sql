-- Research only. No dependency on 0075, no changes to existing tables.
CREATE TABLE IF NOT EXISTS public.keel_research_episodes (
  mint text NOT NULL,
  lock_id bigint NOT NULL,
  locked_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('tracked','sniper_source')),
  portfolio text NOT NULL CHECK (portfolio IN ('A','A0','C','I')),
  status text NOT NULL CHECK (status IN ('Review','Wait','Rejected','Open','Closed')),
  reason text NOT NULL,
  checked_at timestamptz NOT NULL,
  entry_at timestamptz, exit_at timestamptz,
  entry_price float8 CHECK (entry_price > 0), exit_price float8 CHECK (exit_price > 0),
  entry_mc float8, peak float8, pnl float8,
  execution_class text CHECK (execution_class IN ('Verified quote','Excessive impact',
    'Missing buy route','Missing reverse route','Stale quote','Provider unavailable','Exit route disappeared')),
  out_amount numeric(20,0), price_impact_pct float8, round_trip_impact_pct float8,
  quote_source text CHECK (quote_source IN ('jupiter','synthetic_fallback')),
  is_synthetic_quote boolean NOT NULL DEFAULT true,
  jupiter_http_status integer, jupiter_error_code text,
  entry_evidence jsonb, mark_evidence jsonb, exit_evidence jsonb,
  field_sources jsonb NOT NULL DEFAULT '{}', used_cache boolean NOT NULL DEFAULT false,
  cache_age_sec float8 CHECK (cache_age_sec >= 0), missing_fields jsonb NOT NULL DEFAULT '[]',
  score_card smallint, ai_verdict text CHECK (ai_verdict IN ('SUPPORT','WAIT','VETO')),
  ai_status text NOT NULL,
  regime text CHECK (regime IN ('Strong','Normal','Weak')),
  data_degraded boolean NOT NULL DEFAULT false,
  -- Join to the 6D.1 export on (mint,lock_id,rejection_at), never by mint alone.
  rejection_at timestamptz,
  PRIMARY KEY (mint, lock_id, portfolio),
  CHECK (locked_at <= checked_at),
  CHECK (source = 'tracked' OR status = 'Review'),
  CHECK ((status IN ('Open','Closed')) = (entry_at IS NOT NULL)),
  CHECK ((status = 'Closed') = (exit_at IS NOT NULL)),
  CHECK (entry_at IS NULL OR (entry_price IS NOT NULL AND entry_at >= locked_at AND entry_evidence IS NOT NULL)),
  CHECK (exit_at IS NULL OR (exit_price IS NOT NULL AND exit_at >= entry_at AND pnl IS NOT NULL AND exit_evidence IS NOT NULL)),
  CHECK (is_synthetic_quote OR (quote_source='jupiter' AND execution_class='Verified quote'
    AND jupiter_http_status=200 AND entry_evidence->>'verified'='true'
    AND (exit_at IS NULL OR exit_evidence->>'verified'='true')) IS TRUE)
);
CREATE UNIQUE INDEX IF NOT EXISTS keel_research_one_open
  ON public.keel_research_episodes(portfolio,mint) WHERE status='Open';
CREATE INDEX IF NOT EXISTS keel_research_recent
  ON public.keel_research_episodes(checked_at DESC);
