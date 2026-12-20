-- Keep earlier market-context AI observations for audit, never present them as qualitative reviews.
ALTER TABLE keel_research_ai_runs ADD COLUMN IF NOT EXISTS revision text NOT NULL DEFAULT 'research-v1';
CREATE INDEX IF NOT EXISTS keel_research_ai_revision_idx ON keel_research_ai_runs(mint,revision,attempted_at DESC,id DESC);
