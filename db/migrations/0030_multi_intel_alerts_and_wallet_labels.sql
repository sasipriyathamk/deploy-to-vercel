-- Pre-mark existing Multi Intel counts so the first deploy does not flood ntfy.
-- Add a user-editable label on smart / KOL / BC wallets that scans must not overwrite.

ALTER TABLE smart_wallets ADD COLUMN IF NOT EXISTS label text;

INSERT INTO keel_notifications (mint, kind, notified_at, status, sent_at)
SELECT m.mint, 'multi:' || gs.n::text, now(), 'sent', now()
FROM multi_intel m
CROSS JOIN LATERAL generate_series(2, m.wallet_count) AS gs(n)
WHERE m.wallet_count >= 2
ON CONFLICT (mint, kind) DO NOTHING;

UPDATE multi_intel
SET notified_count = wallet_count
WHERE wallet_count >= 2
  AND notified_count IS DISTINCT FROM wallet_count;
