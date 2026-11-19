-- Conf 80+ entry locks. Additive only; does not alter tokens or kp_* paper tables.
CREATE TABLE IF NOT EXISTS conf80_locks (
  mint text PRIMARY KEY,
  symbol text,
  locked_at timestamptz NOT NULL,
  entry_confidence integer NOT NULL,
  entry_price_usd double precision,
  entry_mcap_usd double precision,
  entry_liq_usd double precision,
  cur_confidence integer,
  cur_price_usd double precision,
  cur_mcap_usd double precision,
  gain_pct double precision,
  peak_price_usd double precision,
  peak_mcap_usd double precision,
  peak_gain_pct double precision,
  peak_at timestamptz,
  min_confidence integer,
  last_updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conf80_locks_locked_idx ON conf80_locks (locked_at DESC);

-- Backfill: tokens currently above 80, locked at first-alert (fallback entry), peaks from ATH.
INSERT INTO conf80_locks (
  mint, symbol, locked_at, entry_confidence, entry_price_usd, entry_mcap_usd, entry_liq_usd,
  cur_confidence, cur_price_usd, cur_mcap_usd, gain_pct,
  peak_price_usd, peak_mcap_usd, peak_gain_pct, peak_at, min_confidence, last_updated_at
)
SELECT
  t.mint,
  t.symbol,
  COALESCE(t.first_alert_at, t.entry_at, t.last_checked_at, now()),
  t.confidence,
  COALESCE(t.first_alert_price_usd, t.entry_price_usd, t.last_price_usd),
  COALESCE(t.first_alert_mcap_usd, t.entry_mcap_usd, t.last_mcap_usd),
  t.last_liq_usd,
  t.confidence,
  t.last_price_usd,
  t.last_mcap_usd,
  CASE
    WHEN COALESCE(t.first_alert_price_usd, t.entry_price_usd) > 0 AND t.last_price_usd IS NOT NULL
      THEN (t.last_price_usd / COALESCE(t.first_alert_price_usd, t.entry_price_usd) - 1) * 100
    WHEN COALESCE(t.first_alert_mcap_usd, t.entry_mcap_usd) > 0 AND t.last_mcap_usd IS NOT NULL
      THEN (t.last_mcap_usd / COALESCE(t.first_alert_mcap_usd, t.entry_mcap_usd) - 1) * 100
    ELSE t.gain_pct
  END,
  COALESCE(t.ath_price_usd, t.last_price_usd),
  COALESCE(t.ath_mcap_usd, t.last_mcap_usd),
  CASE
    WHEN COALESCE(t.first_alert_price_usd, t.entry_price_usd) > 0 AND COALESCE(t.ath_price_usd, t.last_price_usd) IS NOT NULL
      THEN (COALESCE(t.ath_price_usd, t.last_price_usd) / COALESCE(t.first_alert_price_usd, t.entry_price_usd) - 1) * 100
    WHEN COALESCE(t.first_alert_mcap_usd, t.entry_mcap_usd) > 0 AND COALESCE(t.ath_mcap_usd, t.last_mcap_usd) IS NOT NULL
      THEN (COALESCE(t.ath_mcap_usd, t.last_mcap_usd) / COALESCE(t.first_alert_mcap_usd, t.entry_mcap_usd) - 1) * 100
    ELSE t.ath_gain_pct
  END,
  COALESCE(t.ath_at, t.first_alert_at, t.entry_at, now()),
  t.confidence,
  now()
FROM tokens t
WHERE t.confidence > 80
ON CONFLICT (mint) DO NOTHING;
