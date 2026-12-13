-- Omega fallback: SOL held by a pump.fun bonding curve (USD), used only when DexScreener has no liquidity.
CREATE TABLE IF NOT EXISTS omega_curve_liq (
  mint text PRIMARY KEY,
  liq_usd double precision NOT NULL,
  sol double precision,
  source text NOT NULL DEFAULT 'pump_curve',
  at timestamptz NOT NULL DEFAULT now()
);
