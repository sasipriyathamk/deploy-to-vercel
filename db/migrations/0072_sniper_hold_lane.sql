-- Seed sniper hold lane (25 Dec 2026). Additive only.
-- wallets.role = 'sniper_source' marks a wallet that only brings tokens in.
-- tokens.sniper_hold = true: pushed only by a sniper_source wallet; not scored, not in the main feed,
-- no alerts or locks until promoted (another enabled non-sniper wallet buys it, or MC >= $11K).
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS role text;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_hold boolean NOT NULL DEFAULT false;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_hold_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_hold_checked_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_hold_mcap_usd double precision;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_promoted_at timestamptz;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS sniper_promote_reason text;
CREATE INDEX IF NOT EXISTS tokens_sniper_hold_idx ON tokens (sniper_hold_checked_at) WHERE sniper_hold;
UPDATE wallets SET role = 'sniper_source'
  WHERE address = 'STorreSu8X6yPLmiEScNHSGDinqV7j84hWjmvH9SPwk' AND role IS NULL;
