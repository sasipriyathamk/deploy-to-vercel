# Phase 6 Research runner

The entry point is `createResearchRunner` in `portfolios.mjs`. The production cycle registers a post-response worker after Primary commits when enabled. Use one serialized writer per Research database. The promise queue serializes calls within that worker only. The SQL adapter accepts `query(sql, params)` and returns an array of rows. Local integration tests use a disposable PGlite instance with 0076 only.

Pass a single timestamped observation to the returned function. Use UTC milliseconds for `at`, a decimal microsecond lock ID string for `candidate.lockId`, and the lock's original source and eligible wallet count. Include the current attempt number. Supply same-mint market and safety observations and any same-cycle review. Missing review information stays pending. Only an explicit unavailable status enables I to shadow an outage. The runner consumes evidence and never calls the Primary AI or writes its journal. A mirrors entry rules on supplied evidence, A0 skips AI, C skips only the score threshold and I mirrors A except on outages.

Feed subsequent marks using the original candidate identity. Provide token decimals and a fresh timestamped SOL/USD reference in microdollars as in Phase 6A. Use the injected observer with fixtures for offline work. The default observer performs HTTP quote requests when invoked. A pause callback suspends the entire Research runner, including marks.

Keep the 20-second cache local to the worker. It does not lengthen quote validity. A stale, excessive-impact or failed quote preserves its diagnostic class and uses a synthetic paper price. The frozen fee estimate applies only to synthetic legs. Pool fees and impact in a valid quote are already embedded. A lost exit route leaves evidence on the mark or produces a synthetic paper close on an exit signal. This is not proof of liquidation. Only use `verifiedClosed` for the two-leg quote cohort. Those returns still exclude transaction landing risk and network fees.

Join a 6D.1 export with `linkDelayedOutcomes`. Missing matches stay null. Regime and data quality are independent inputs and have no vote. The historical Phase 2 replay retains the exact hash-pinned 5fe90ba rules so the new ownership calculation cannot change older studies.

## Activation after release approval

1. Confirm existing Keel tables and migrations through 0074. Apply only `db/migrations/0076_keel_research_episodes.sql` followed by `db/migrations/0077_keel_research_runtime.sql`. Skip 0075. Confirm the single control row has id 1 and paused true before enabling a new installation. Reapplying the migration preserves its current state.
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
