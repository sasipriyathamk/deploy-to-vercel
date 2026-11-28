-- Keel Intel: an immutable entry snapshot (insert-only; no code path updates intel_entries, a test enforces it) per Multi Intel token, a timeline of count increases, and live fields.
-- Also: tokens first seen only through a transfer (airdrop / fee payout / plain transfer) are tagged, and the ones
-- with no real buy and no Conf80 lock are archived through the normal archive state (never hard-deleted).
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS transfer_discovered boolean NOT NULL DEFAULT false;
UPDATE tokens t SET transfer_discovered = true
WHERE EXISTS (SELECT 1 FROM raw_events r WHERE r.mint = t.mint AND r.side IN ('transfer_in', 'transfer_out'))
  AND NOT EXISTS (SELECT 1 FROM raw_events r WHERE r.mint = t.mint AND r.side = 'buy' AND NOT COALESCE(r.err, false));
UPDATE tokens t SET status = 'archived', archive_reason = 'transfer_only', archived_at = now()
WHERE t.transfer_discovered
  AND t.status IN ('candidate', 'watching')
  AND NOT EXISTS (SELECT 1 FROM conf80_locks c WHERE c.mint = t.mint)
  AND NOT EXISTS (SELECT 1 FROM multi_intel m WHERE m.mint = t.mint);
CREATE TABLE IF NOT EXISTS intel_entries (
  mint text PRIMARY KEY,
  entry_at timestamptz NOT NULL,
  entry_count int NOT NULL DEFAULT 2,
  entry_mcap_usd double precision,
  entry_price_usd double precision,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'live',
  approx boolean NOT NULL DEFAULT false,
  approx_note text,
  captured_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS intel_events (
  mint text NOT NULL,
  count int NOT NULL,
  at timestamptz NOT NULL,
  mcap_usd double precision,
  approx boolean NOT NULL DEFAULT false,
  wallet text,
  label text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, count)
);
CREATE TABLE IF NOT EXISTS intel_live (
  mint text PRIMARY KEY,
  price_usd double precision,
  mcap_usd double precision,
  liq_usd double precision,
  price_at timestamptz,
  peak_mcap_usd double precision,
  peak_price_usd double precision,
  peak_at timestamptz,
  pool_address text,
  candle_at timestamptz,
  next_candle_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intel_entries_entry_at_idx ON intel_entries (entry_at DESC);
