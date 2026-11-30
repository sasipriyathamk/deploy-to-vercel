-- CRY-59: extra token sources besides tracked wallets (GMGN trending / smart / KOL signals, DexScreener trending bar, boosts, paid profiles/ads).
-- discovery_source = the external source that first brought the token into Keel (NULL = a tracked wallet did).
-- discovery_sources = every external source that has listed it (badges + filters). token_sources keeps first/last seen per source.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS discovery_source text;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS discovery_sources text[];
CREATE TABLE IF NOT EXISTS token_sources (
  mint text NOT NULL,
  source text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  hits integer NOT NULL DEFAULT 1,
  first_mcap_usd double precision,
  inserted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (mint, source)
);
CREATE INDEX IF NOT EXISTS token_sources_source_idx ON token_sources (source, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS tokens_discovery_source_idx ON tokens (discovery_source) WHERE discovery_source IS NOT NULL;
CREATE TABLE IF NOT EXISTS source_runs (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  result jsonb NOT NULL
);
