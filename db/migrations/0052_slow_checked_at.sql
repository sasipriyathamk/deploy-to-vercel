-- Last slow-lane attempt (dust under $5K or above $50M) when Dex/Jupiter had no quote.
-- Rotates that token off the head of the gains queue without touching last_checked_at or price_at,
-- so Conf80 does not treat the old market cap as a fresh observation.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS slow_checked_at timestamptz;
