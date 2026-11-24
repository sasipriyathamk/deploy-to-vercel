ALTER TABLE smart_wallets ADD COLUMN IF NOT EXISTS labels text[] NOT NULL DEFAULT '{}';
UPDATE smart_wallets SET labels = ARRAY[source] WHERE cardinality(labels) = 0;
CREATE INDEX IF NOT EXISTS smart_wallets_labels_idx ON smart_wallets USING gin (labels)
