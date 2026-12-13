ALTER TABLE conf80_lock_ledger ADD COLUMN IF NOT EXISTS first_liq_usd double precision;
ALTER TABLE conf80_lock_ledger ADD COLUMN IF NOT EXISTS first_confidence integer;
ALTER TABLE conf80_lock_ledger ADD COLUMN IF NOT EXISTS first_seen_at timestamptz;
UPDATE conf80_lock_ledger g SET first_liq_usd=c.entry_liq_usd, first_confidence=c.entry_confidence, first_seen_at=t.first_seen_at
FROM conf80_locks c LEFT JOIN tokens t USING(mint)
WHERE g.mint=c.mint AND NOT c.relock AND g.first_locked_at=c.locked_at AND g.first_confidence IS NULL;

CREATE TABLE IF NOT EXISTS degen_samples (
 mint text NOT NULL, bucket integer NOT NULL, observed_at timestamptz NOT NULL,
 mc double precision NOT NULL, liq double precision, vol5 double precision, vol60 double precision,
 buys integer, sells integer, PRIMARY KEY (mint,bucket)
);
