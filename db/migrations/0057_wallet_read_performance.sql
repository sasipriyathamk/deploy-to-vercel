-- Match enabledWallets' oldest-first rotation without sorting all enabled wallets.
CREATE INDEX IF NOT EXISTS wallets_enabled_poll_order_idx
  ON wallets (last_polled_at ASC NULLS FIRST) WHERE enabled = true;

-- Match the directory's complete ORDER BY, including ties on display name.
CREATE INDEX IF NOT EXISTS public_figures_directory_order_idx
  ON public_figures (lower(name), slug);

-- Cover the wallet review's first real buy aggregation without reading sell/error rows.
-- Keep the predicate identical to pulled(); NULL err is treated as not errored there.
CREATE INDEX IF NOT EXISTS raw_events_wallet_buy_review_idx
  ON raw_events (wallet, mint, (COALESCE(block_time, ingested_at)))
  WHERE side = 'buy' AND NOT COALESCE(err, false) AND mint IS NOT NULL;
