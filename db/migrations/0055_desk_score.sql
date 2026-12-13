-- A null score means no published token score was observed alongside that confidence.
ALTER TABLE desk_evidence ADD COLUMN IF NOT EXISTS token_score integer CHECK (token_score BETWEEN 0 AND 100);
