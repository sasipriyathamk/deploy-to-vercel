# Wallet performance and rollout checks

This is a bounded optimization pass, not a guarantee that every pipeline stage fits its deadline.
It does not change polling frequency, wallet enablement, provider budgets, pool size, trading rules,
or existing data. Never run a production deployment just to benchmark this branch.

## Changes

- Wallet outcome reads retain the existing 60-second freshness window, but concurrent callers
  now share a load. Cache entries are bounded to 32 per database handle. Failed loads retry;
  wallet labels and tracking flags are still read fresh on every request.
- Wallet/figure navigation gets loading boundaries instead of waiting silently for DB work.
- Index migration matches enabled-wallet rotation, directory ordering, and the real-buy
  aggregation. These are additive indexes, not table rewrites or data deletion.
- Recheck's queue window now includes time already spent on price refresh/main-wallet polling.
  Shadow work ends at 85 seconds from the shared drain start, reserving 15 seconds for later work.
- Drain timeout responses retain completed polling results, read real pending queue counts and
  flag incomplete tallies, rather than reporting a fabricated empty queue.

## Before merging/deploying

Run `npm test -- --maxWorkers 2`, `npm run lint`, `npx tsc --noEmit`, and `npm run build`.
Review the preview's Wallets and Public Figures navigation with a preview-only database.
Do not copy production credentials or attach Production's database to a preview for a test.

The migration runner applies ordinary `CREATE INDEX IF NOT EXISTS` statements during build.
On large existing tables, index creation can block writes and increase DB CPU/storage use.
Choose a low-traffic rollout window and inspect table sizes first. For a large production
`raw_events`, have an operator precreate the same indexes with `CREATE INDEX CONCURRENTLY`
**outside a transaction** before merging; the migration will then skip those index names.
Confirm index definitions match, not just their names. Do not use VACUUM FULL as a blanket fix.

## Verify after an explicitly approved deployment

- Compare similar traffic windows, cache state, and data sizes using function duration p50/p95,
  page navigation timings and query plans. Test cold as well as warm loads. Local index eligibility
  and single-flight tests do not establish a production latency improvement.
- Inspect `/api/health`: `queue`, `depthByType`, `runs`, `watchingFreshness`, and `ingest`.
  HTTP 200 or `ok: true` alone does not prove the queue is drained.
- Check poll, parse, recheck and gains logs for deadlines, provider backoff, and real ingestion.
  A timed-out drain is incomplete even if its HTTP status is 200. `countsIncomplete` means its
  processed/failed tallies are unavailable, not zero work.
- Use the read-only queries below to distinguish due work from intentionally delayed jobs.

```sql
SELECT type, status, count(*) AS jobs,
       count(*) FILTER (WHERE status = 'pending' AND run_after <= now()) AS due,
       min(run_after) FILTER (WHERE status = 'pending') AS oldest_scheduled,
       min(locked_at) FILTER (WHERE status = 'running') AS oldest_lock
FROM pipeline_jobs GROUP BY type, status ORDER BY type, status;

SELECT count(*) FILTER (WHERE enabled) AS enabled,
       count(*) FILTER (WHERE enabled AND last_polled_at IS NULL) AS never_polled,
       min(last_polled_at) FILTER (WHERE enabled) AS oldest_enabled_poll,
       max(last_polled_at) FILTER (WHERE enabled) AS newest_enabled_poll
FROM wallets;

SELECT route, started_at, finished_at FROM pipeline_runs ORDER BY route;

SELECT provider, status, count(*) AS calls
FROM provider_calls WHERE created_at >= now() - interval '30 minutes'
GROUP BY provider, status ORDER BY provider, status;
```

## Remaining limits

`withCronDeadline` uses `Promise.race`, not cancellation: already-running work can settle after
its deadline and lease release. Fixing end-to-end cancellation requires propagating a signal
through providers, database calls and queue jobs; this pass does not claim to solve it.
The 15-second recheck reserve is cooperative headroom, not a bound on every follow-up operation.
The 500-wallet batch cap and provider backpressure mean a large enabled-wallet list rotates
across ticks. Retain cursors, respect provider quotas, and check actual poll ages before promising
all wallets are polled every five minutes. Do not increase pool limits or cron frequency blindly.
