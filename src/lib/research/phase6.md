# Phase 6 Research runner

The entry point is `createResearchRunner` in `portfolios.mjs`. The production cycle registers a post-response worker after Primary commits when enabled. Use one serialized writer per Research database. The promise queue serializes calls within that worker only. The SQL adapter accepts `query(sql, params)` and returns an array of rows. Local integration tests use a disposable PGlite instance with 0076 through 0078.

Pass a single timestamped observation to the returned function. Use UTC milliseconds for `at`, a decimal microsecond lock ID string for `candidate.lockId`, and the lock's original source and eligible wallet count. Include the current attempt number. Supply same-mint market and safety observations and any same-cycle review. Missing review information stays pending. Only an explicit unavailable status enables I to shadow an outage. The runner consumes evidence and never calls the Primary AI or writes its journal. A mirrors entry rules on supplied evidence, A0 skips AI, C skips only the score threshold and I mirrors A except on outages.

Feed subsequent marks using the original candidate identity. Provide token decimals and a fresh timestamped SOL/USD reference in microdollars as in Phase 6A. Use the injected observer with fixtures for offline work. The default observer performs HTTP quote requests when invoked. A pause callback suspends the entire Research runner, including marks.

Keep the 20-second cache local to the worker. It does not lengthen quote validity. A stale, excessive-impact or failed quote preserves its diagnostic class and uses a synthetic paper price. The frozen fee estimate applies only to synthetic legs. Pool fees and impact in a valid quote are already embedded. A lost exit route leaves evidence on the mark or produces a synthetic paper close on an exit signal. This is not proof of liquidation. Only use `verifiedClosed` for the two-leg quote cohort. Those returns still exclude transaction landing risk and network fees.

Join a 6D.1 export with `linkDelayedOutcomes`. Missing matches stay null. Regime and data quality are independent inputs and have no vote. The historical Phase 2 replay retains the exact hash-pinned 5fe90ba rules so the new ownership calculation cannot change older studies.

## Activation after release approval

1. Confirm existing Keel tables and migrations through 0074. For a new installation apply 0076, 0077 and 0078 in that order. Skip 0075. Confirm the single control row has id 1 and paused true before enabling a new installation. Reapplying the migration preserves its current state.
2. Verify DATABASE_URL, CRON_SECRET and free Jupiter quote access (JUPITER_API_KEY). For C when Primary stops at score, configure KEEL_RESEARCH_GROQ_API_KEY explicitly. Reusing GROQ_API_KEY shares provider quota. Without that extra review, score-only candidates lacking AI evidence stay pending. Allow one extra review per discovery.
3. Set KEEL_RESEARCH_ENABLED=1 and deploy the tested revision with the DB switch still paused. Verify the minutely /api/cycle cron, Paused in /agent and GET /api/agent/research. The summary can be cached for five minutes.
4. Run the following to start or resume Research.

```sql
UPDATE public.keel_research_control SET paused=false WHERE id=1;
```

5. After a discovery and position check, inspect the following and compare with Primary cycle timestamps. Confirm tracked decisions, no sniper entries, and delayed observations once due. Check both quote legs before interpreting any verified returns.

```sql
SELECT * FROM public.keel_research_control WHERE id=1;
SELECT * FROM public.keel_research_daily ORDER BY day DESC LIMIT 2;
SELECT portfolio,source,status,is_synthetic_quote,count(*)
FROM public.keel_research_episodes GROUP BY 1,2,3,4;
SELECT count(*) FROM public.keel_research_delayed;
```

6. To pause independently, run `UPDATE public.keel_research_control SET paused=true WHERE id=1;`. This stops new Research runs including marks. An in-flight worker may finish. Removing the env switch disables scheduling on redeploy.

## Operating limits

The minute trigger permits five-minute discovery without rounding up to six minutes. Position checks normally run about every two minutes. Scheduler jitter can delay due work. Research gets up to 30 seconds within the function deadline. A busy lease or insufficient time can skip observations. Never reconstruct an entry from later evidence.

The UTC guard reserves 1,000,000 bytes per run, then charges estimated SQL, parameters, returned data and overhead. A lost worker leaves its reservation charged. Research pauses when the next reservation would exceed 250,000,000 bytes or a run exceeds its allowance. A new UTC day has a fresh budget. Compare estimates against Neon transfer metrics daily. Primary, dashboard reads and actual network billing are outside this estimate. Write bytes measure serialized write parameters. Synthetic counts refer to fill legs.

## Reading the report

Only distinct closed tracked mints in the verified cohort count toward each portfolio's 50-mint investigation threshold. Returns are trade-weighted on the fixed paper size. The sensitivity comparison removes one positive winner, with ties broken deterministically. Regime is observational. Degraded data is counted separately.

Diagnostic counts can overlap. Intake flags losses at stop or observed rejection returns at or below −50% after six hours. Mechanical flags include score failures. AI veto requires an explicit VETO. Execution flags synthetic fills or lost reverse routes. Timing flags losing time-limit or trailing exits. Investigate these associations before drawing causal conclusions.

## Phase 6.1 release notes

This revision adds observation and diagnostics. Primary still uses $8.5K depth, 2/4/8 attempts and a 90-minute maximum. Research A/A0/C/I retain $12K, four checks and one hour. A cannot be treated as a matched live Primary control across these policy changes.

### Replay provenance and live pool age

Use `policy_version = 'keel-research-6.1'` for this cohort. Memory stores the same string in `snapshot.policy_version` alongside schema `version: 1`. Episode marks and exits retain the entry version. A previously waiting lock takes the version of its next decision. Expiry sweeps tag both records together. Successful watch-only passes clear the last error while preserving the last Primary-linked cycle ID and timestamp.

The audited database tables cannot reliably establish the age of today's missing pools. For age-only gaps the secondary provider requests GeckoTerminal's exact Solana pool. It must match both pool address and base mint. A valid live creation timestamp is measured against the observation clock. It does not set used_cache or data_degraded by itself. A missing, future, mismatched or rate-limited timestamp leaves age unknown. Never substitute the lock time.

### Activation after approval

1. Verify 0076 and 0077 are already present. Apply only `db/migrations/0078_keel_research_memory.sql` before deploying this writer, even with the observer off. It adds nullable policy_version columns to episodes and delayed outcomes and creates the memory table and index. Never run the bulk migrator as part of this step.
2. Deploy first with `KEEL_RESEARCH_MEMORY` unset. Existing Research controls continue to apply. Check the new `delayed` coverage in `GET /api/agent/research` after the five-minute cache refresh. The 88 pre-deploy tracked rejections stay unqueued. Delayed verification applies only to post-deploy rejections. Legacy rows retain NULL policy_version and are excluded from the active delayed coverage counts. Never backfill them from historical estimates.
3. For a fresh tracked rejection check the exact mint, lock ID, portfolio, millisecond timestamp and pool. Check coverage at 15 minutes, 1h, 6h, 24h, 48h, 72h and 7d. A queued rejection lacking a live anchor is explicitly missing. Expired waiting rows receive missing-anchor records in the same SQL statement. Ordinary episode and queue writes are separate. An interruption between them appears as an increase in unqueued rows and needs investigation.
4. Enable `KEEL_RESEARCH_MEMORY=1` with existing `KEEL_RESEARCH_ENABLED=1` and redeploy. Confirm the control row is unpaused and the UTC budget has capacity. No new provider credentials are needed. On the next tracked lock check the read-only API's latest 24 observations under `memory`. Missing table or read failure returns null. A disabled observer omits the property.
5. Verify Primary journal counts and position management independently. Check real Gateway and Groq finish codes, structured outputs and refusal handling. Check the Coinbase SOL-USD ticker is reachable when DexScreener is stale. Both timestamps must satisfy the freshness checks. Invalid reference data must keep Jupiter evidence synthetic.
6. To disable only the observer remove its environment flag and redeploy. To suspend all Research including observations and marks, set the existing control row paused. Do not drop the history table on rollback.

### Sampling limits

The existing minutely cron runs the observer after the Primary response, including ticks skipped by Primary. First observation targets the next tick. Timing depends on lock commit time, available lease, provider latency and scheduler jitter. No new cron, safety lookup, AI review, executable quote or paper trade is issued by this observer. It takes at most 12 due tracked locks per tick, 24 observations per lock, within 90 minutes. It shares Research's estimated 250 MB UTC budget. Compare against actual transfer before increasing any limits.

The observer reads lock-time provenance even before intake. Terminal Primary statuses, special sources and unverified locks are excluded. It reuses fresh same-lock decisions or requests batched market quotes. The first missing quote gets one fast retry. Persistent gaps return to five minutes. Underage pools target eligibility. Improving depth and hourly volume with a buy majority target one minute. Score-only waits target two minutes. Standard waits target five minutes. Low-cap or low-depth observations stop after two samples. Changes and running peaks reset across pool switches or quote gaps. Only price and depth relative to the lock use the mint-level baseline.

### Read-only checks

```sql
SELECT date_trunc('hour', observed_at) AS hour_utc, count(*) AS observations,
       count(DISTINCT mint) AS mints, max(sample_no) AS maximum_checks
FROM public.keel_research_memory
WHERE observed_at >= now() - interval '24 hours'
GROUP BY 1 ORDER BY 1 DESC;

SELECT e.reason, count(*) AS rejected,
       count(d.mint) AS queued, count(*) FILTER (WHERE d.mint IS NULL) AS unqueued
FROM public.keel_research_episodes e
LEFT JOIN public.keel_research_delayed d USING (mint,lock_id,portfolio)
WHERE e.source='tracked' AND e.status='Rejected'
  AND e.policy_version='keel-research-6.1'
  AND e.rejection_at >= now() - interval '24 hours'
GROUP BY e.reason;
```

Prospective observations and prior approximate path reconstructions must remain separate. Only verified round trips count toward the 50-distinct-mint research threshold.
