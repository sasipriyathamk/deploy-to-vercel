-- Scheduling only: historical membership and catalyst evidence remain intact.
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS poll_tier text NOT NULL DEFAULT 'primary';
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS poll_head_signature text;
