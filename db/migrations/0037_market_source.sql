-- CRY-50: which source produced the live market numbers. dexscreener = normal, dex_pair = DexScreener by the migrated pool address,
-- jupiter or gmgn = DexScreener failed or was wrong, dex+jupiter = DexScreener with null liquidity or volume filled from Jupiter.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS market_source text;
