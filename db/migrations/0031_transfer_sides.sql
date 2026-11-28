-- A token that arrives with no quote leg (airdrop, spam drop, plain transfer) is a transfer, not a buy.
-- Widen the side check, then fix the rows that are certain from stored data alone: a tx made only of
-- System / Token / Token-2022 / ATA / ComputeBudget / Memo programs cannot swap.
-- Rows that need the quote legs (USDC / WSOL payments, fee payer on another signer) are re-read from the chain
-- by the one-off backfill, using the same classifier.
ALTER TABLE raw_events DROP CONSTRAINT IF EXISTS raw_events_side_chk;
ALTER TABLE raw_events ADD CONSTRAINT raw_events_side_chk CHECK (side IN ('buy', 'sell', 'unknown', 'transfer_in', 'transfer_out'));
CREATE TABLE IF NOT EXISTS multi_intel_recount_log (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  kind text,
  old_count int,
  new_count int,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
UPDATE raw_events SET side = CASE WHEN side = 'buy' THEN 'transfer_in' ELSE 'transfer_out' END
WHERE side IN ('buy', 'sell')
  AND cardinality(programs) > 0
  AND programs <@ ARRAY['11111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', 'ComputeBudget111111111111111111111111111111', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo']::text[];
