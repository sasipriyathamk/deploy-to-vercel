-- FOMO display data. Display and shadow-record only: nothing here is read by confidence, lock, Intel gates or alerts.
CREATE TABLE IF NOT EXISTS fomo_cache (
  mint text PRIMARY KEY,
  body jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS fomo_lock_snapshots (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  lock_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  mins_after_lock integer,
  pre_lock_theses integer,
  pre_lock_authors integer,
  pre_lock_capped boolean,
  post30_theses integer,
  post30_authors integer,
  post30_capped boolean,
  total_theses integer,
  tape_buy_usd_30m double precision,
  tape_sell_usd_30m double precision,
  tape_net_usd_30m double precision,
  tape_covers_30m boolean,
  holders_total integer,
  top10_value_usd double precision,
  top1_share_of_top10 double precision,
  top10_pct_of_mcap double precision,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS fomo_lock_snapshots_mint_idx ON fomo_lock_snapshots (mint, captured_at DESC);
CREATE TABLE IF NOT EXISTS fomo_session_state (
  id integer PRIMARY KEY,
  refresh_token text NOT NULL,
  env_fingerprint text NOT NULL,
  rotated_at timestamptz NOT NULL DEFAULT now()
)
;
CREATE TABLE IF NOT EXISTS fomo_fallback_usage (
  source text NOT NULL,
  month text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  credits double precision NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, month)
)
