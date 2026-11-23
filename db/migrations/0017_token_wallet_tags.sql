-- Cached Smart / KOL wallet lists from GMGN token_top_holders (on-click, 15 min TTL).
CREATE TABLE IF NOT EXISTS token_wallet_tags (
  mint text PRIMARY KEY,
  smart jsonb NOT NULL DEFAULT '[]'::jsonb,
  kol jsonb NOT NULL DEFAULT '[]'::jsonb,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
