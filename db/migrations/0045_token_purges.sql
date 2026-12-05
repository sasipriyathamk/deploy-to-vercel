-- Sub-$5K purge log + on/off switch. Separate counter: not read by lifecycle/dead-stage logic.
CREATE TABLE IF NOT EXISTS token_purges (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  symbol text,
  purged_at timestamptz NOT NULL DEFAULT now(),
  first_seen_at timestamptz,
  last_mcap double precision,
  lock_mcap double precision,
  seen_mcap double precision,
  peak_mcap double precision,
  basis text,
  peak_x double precision,
  was_locked boolean NOT NULL DEFAULT false,
  was_intel boolean NOT NULL DEFAULT false,
  category text NOT NULL
);
CREATE INDEX IF NOT EXISTS token_purges_mint_idx ON token_purges (mint);
CREATE INDEX IF NOT EXISTS token_purges_at_idx ON token_purges (purged_at DESC);
CREATE TABLE IF NOT EXISTS token_purge_control (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO token_purge_control (id, enabled) VALUES (1, false) ON CONFLICT (id) DO NOTHING
