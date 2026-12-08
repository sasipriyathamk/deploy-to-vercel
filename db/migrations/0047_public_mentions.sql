CREATE TABLE IF NOT EXISTS token_public_mentions (
  mint text PRIMARY KEY REFERENCES tokens(mint) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  sources jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public_mention_budget (
  id integer PRIMARY KEY CHECK (id = 1),
  hour_bucket bigint NOT NULL,
  day_bucket bigint NOT NULL,
  hourly_calls integer NOT NULL,
  daily_calls integer NOT NULL
);
