-- Helius credit accounting for the once-per-token capture trace (estimated credits per token).
ALTER TABLE capture_once ADD COLUMN IF NOT EXISTS credits integer NOT NULL DEFAULT 0;
