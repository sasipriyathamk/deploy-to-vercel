-- Curve Watch: remember the exchange id DexScreener reports for a token (meteoradbc = still on the Meteora virtual curve,
-- pumpfun = still on the pump.fun bonding curve, anything else = migrated). Filled by the normal price refresh.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS dex_id text;
-- The main wallet must be tracked. It already is on prod (named Knee, which is kept). This only guarantees the row exists.
INSERT INTO wallets (address, label, enabled) VALUES ('DZcyYa9aPRFnbkDPn3HYvfpiRH9GBz3EjTB5fLjk8Vge', 'Main', true) ON CONFLICT (address) DO NOTHING;
