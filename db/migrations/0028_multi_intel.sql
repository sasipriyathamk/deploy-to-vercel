-- Multi Intel (owner request 2026-11-28): a token that 2+ distinct tracked wallets BOUGHT (sells ignored).
-- A separate label + alert; it does not touch the Conf80 / A+ gates or scoring.
CREATE TABLE IF NOT EXISTS multi_intel (
  mint text PRIMARY KEY,
  wallet_count integer NOT NULL,
  wallets jsonb NOT NULL DEFAULT '[]'::jsonb,
  reached_at timestamptz NOT NULL,
  last_buy_at timestamptz,
  notified_count integer NOT NULL DEFAULT 0,
  notified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS multi_intel_count_idx ON multi_intel (wallet_count DESC, last_buy_at DESC);

-- Backfill from existing raw_events (currently tracked wallets only). Already "notified" so the deploy does not blast old tokens.
INSERT INTO multi_intel (mint, wallet_count, wallets, reached_at, last_buy_at, notified_count, notified_at)
SELECT f.mint, count(*)::int,
  jsonb_agg(jsonb_build_object('address', f.wallet, 'label', f.label, 'firstBuyAt', f.first_buy) ORDER BY f.first_buy),
  (array_agg(f.first_buy ORDER BY f.first_buy))[2], max(f.last_buy), count(*)::int, now()
FROM (
  SELECT r.mint, r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label,
    min(COALESCE(r.block_time, r.ingested_at)) AS first_buy, max(COALESCE(r.block_time, r.ingested_at)) AS last_buy
  FROM raw_events r JOIN wallets w ON w.address = r.wallet
  WHERE r.side = 'buy' AND r.mint IS NOT NULL AND NOT COALESCE(r.err, false)
  GROUP BY r.mint, r.wallet, w.label
) f
GROUP BY f.mint HAVING count(*) >= 2
ON CONFLICT (mint) DO NOTHING;
