-- Display-only social research. Nothing here is read by confidence, locks, Intel, alerts or ingestion.
CREATE TABLE IF NOT EXISTS social_reports (
  id bigserial PRIMARY KEY,
  mint text NOT NULL REFERENCES tokens(mint) ON DELETE CASCADE,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  heat integer NOT NULL,
  subscores jsonb NOT NULL,
  counts jsonb NOT NULL,
  ai jsonb,
  ai_error text,
  monid_cost_usd double precision,
  ai_cost_usd double precision,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  timing jsonb
);
CREATE INDEX IF NOT EXISTS social_reports_mint_idx ON social_reports (mint, fetched_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS social_posts (
  id bigserial PRIMARY KEY,
  report_id bigint NOT NULL REFERENCES social_reports(id) ON DELETE CASCADE,
  platform text NOT NULL,
  post_id text,
  url text,
  author text,
  followers integer,
  text text,
  published_at timestamptz,
  likes integer,
  replies integer,
  reposts integer,
  views integer,
  class text NOT NULL CHECK (class IN ('good', 'shill', 'spam')),
  ticker_only boolean NOT NULL DEFAULT false,
  weight double precision NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS social_posts_report_idx ON social_posts (report_id);

CREATE TABLE IF NOT EXISTS social_profiles (
  id bigserial PRIMARY KEY,
  report_id bigint NOT NULL REFERENCES social_reports(id) ON DELETE CASCADE,
  kind text NOT NULL,
  handle text,
  url text,
  followers integer,
  bio text,
  joined_at timestamptz,
  username_changes integer,
  verified boolean,
  country text,
  link_match text,
  red_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS social_profiles_report_idx ON social_profiles (report_id);

CREATE TABLE IF NOT EXISTS social_research_guard (
  mint text PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS social_research_budget (
  id integer PRIMARY KEY CHECK (id = 1),
  day_bucket bigint NOT NULL,
  daily_fetches integer NOT NULL
);
