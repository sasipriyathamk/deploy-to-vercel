-- Review only. Outside the migration runner. Build this supporting index separately
-- in production with CREATE INDEX CONCURRENTLY, after checking cost and disk headroom.
CREATE INDEX IF NOT EXISTS k3_discovery_clock ON public.tokens(first_seen_at, mint);

CREATE TABLE IF NOT EXISTS public.k3_checkpoints (
  mint text NOT NULL CHECK (octet_length(mint) BETWEEN 1 AND 44),
  first_seen_at timestamptz NOT NULL,
  horizon_min smallint NOT NULL CHECK (horizon_min IN (0,15,60,360,1440)),
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  status_at_read text NOT NULL CHECK (octet_length(status_at_read)<=40),
  locked_by_observation boolean NOT NULL,
  pool text CHECK (octet_length(pool) BETWEEN 1 AND 44),
  provider text NOT NULL CHECK (provider IN ('gmgn','dexscreener','geckoterminal','coingecko','jupiter','birdeye')),
  cap_origin text NOT NULL CHECK (cap_origin IN ('marketCap','fdv')),
  price_usd float8 NOT NULL CHECK (price_usd>0 AND price_usd<'Infinity'),
  cap_usd float8 NOT NULL CHECK (cap_usd>0 AND cap_usd<'Infinity'),
  liq_usd float8 CHECK (liq_usd>=0 AND liq_usd<'Infinity'),
  PRIMARY KEY (mint,first_seen_at,horizon_min),
  CHECK (observed_at BETWEEN first_seen_at + horizon_min * interval '1 minute'
                        AND first_seen_at + horizon_min * interval '1 minute' + CASE WHEN horizon_min=0 THEN interval '5 minutes' ELSE interval '2 minutes' END),
  CHECK (observed_at<=recorded_at)
);
CREATE INDEX IF NOT EXISTS k3_daily_clock ON public.k3_checkpoints(recorded_at);

-- Per-pilot request claims and 429 receipts survive cold starts. Append only.
CREATE TABLE IF NOT EXISTS public.k3_dex_ticks (
  tick timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('claim','429')),
  until_at timestamptz NOT NULL,
  PRIMARY KEY (tick,kind)
);
