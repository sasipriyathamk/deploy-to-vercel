-- Eliminate sequential scan churn on pipeline_jobs (215k+ done rows, zero row deletions).
-- For zero-lock live Neon rollout, run the equivalent CREATE INDEX CONCURRENTLY statements first;
-- IF NOT EXISTS makes this migration a clean no-op once those indexes exist.

-- Active queue lookups (claimJobs, ingestBanner, countPendingParseRpc, Surveillance)
CREATE INDEX IF NOT EXISTS pipeline_jobs_open_type_run_idx
  ON pipeline_jobs (type, run_after, id)
  WHERE status IN ('pending', 'running');

-- Trade recheck dedupe (latestMintJobCreatedAt) without scanning 204k+ parse_rpc rows
CREATE INDEX IF NOT EXISTS pipeline_jobs_mint_created_idx
  ON pipeline_jobs (type, (payload->>'mint'), created_at DESC)
  WHERE payload ? 'mint';

-- Index-only scan for pipelineStats GROUP BY type, status
CREATE INDEX IF NOT EXISTS pipeline_jobs_status_type_idx
  ON pipeline_jobs (status, type);
