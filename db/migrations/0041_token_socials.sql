-- Display-only Dex paid / CTO / social links per token. Not read by conf, lock, Intel gates or Keelo.
CREATE TABLE IF NOT EXISTS token_socials (
  mint text PRIMARY KEY REFERENCES tokens(mint),
  dex_paid boolean NOT NULL DEFAULT false,
  cto boolean NOT NULL DEFAULT false,
  cto_at timestamptz,
  orders jsonb NOT NULL DEFAULT '[]'::jsonb,
  boosts jsonb NOT NULL DEFAULT '[]'::jsonb,
  twitter_handle text,
  twitter_url text,
  telegram text,
  website text,
  sources jsonb NOT NULL DEFAULT '{}'::jsonb,
  description text,
  fetched_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS token_socials_fetched_idx ON token_socials (fetched_at);
CREATE INDEX IF NOT EXISTS token_socials_paid_idx ON token_socials (dex_paid, cto) WHERE dex_paid OR cto;
