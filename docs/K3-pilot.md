# K3 · Three-day observation pilot for quant review

**Disabled draft.** The proposal in [db/proposals/k3-checkpoints.sql](../db/proposals/k3-checkpoints.sql) is outside migrations. No live DDL, environment changes, commercial data calls, extra cron or changes to trading, scoring or selection. The review must precede any activation.

## Sampling contract

- The population is all public.tokens first seen during a 72-hour window starting at UTC midnight. Include seen, held, rejected, unselected and locked tokens. A mint discovered late does not get a new clock. first_seen_at can be transaction time before ingestion, so T0 coverage can be poor. Preserve that denominator.
- Only T0, +15, +60, +360 and +1440 minutes. The outcome window is [target, target + 120s]. The existing parse tick schedules an isolated callback after a successful queue drain. It considers targets aged 2–6 minutes, with overlapping retries for delayed commits. No token polling. Up to 64 candidates per horizon per pass, 128 due, 64 actual inserts. Clusters, slow ticks and missing quotes can leave gaps. No processing after 72 hours. The final day's 24h outcomes are censored.
- Take the earliest positive, origin-tagged price and cap. Sources are GMGN rank history (market_cap), K2 capture source rows, token checks and the Dex market cache, using the observation clock. Reject mixed timestamps, untagged or estimated supply caps and invalid amounts. GMGN info/watch uses price times supply and is excluded. Cap origin is stored as cap_origin alongside provider. A cache hit never implies a new observation. Only known pool matches may follow a known T0 pool. When T0 or its pool is absent, keep observations for coverage only. For return analysis require a T0, identical non-null pools and compatible cap definitions. Use price ratios for price returns. Do not score FDV as circulating cap.
- status_at_read is operational context at collection. locked_by_observation uses the available current lock timestamp. Neither is a safe pre-entry model feature. Relocks can obscure earlier locks. Compare groups using immutable timestamps only.
- No pending placeholder or historical UPDATE. A transaction-scoped advisory lock serializes pilot writers, with the quota query in a separate statement under READ COMMITTED. Unique (mint, first_seen_at, horizon_min) and ON CONFLICT DO NOTHING protect replay. A missed window is an absent row, never a zero return. Logs contain per-tick due, observed, inserted and capacity. Do not sum due across overlaps.

## Cost model

| Quantity | UTC day | 72 hours |
|---|---:|---:|
| Existing 2-minute ticks, maximum scheduled | 720 | 2,160 |
| Added scheduled invocations or provider requests | 0 | 0 |
| Steady-state ceiling at 1,600 discoveries/day and 5 observations | 8,000 | 24,000 |
| Hard writer admission using 768 B charged per insert | 6,144,000 B | 18,432,000 B |
| Estimated DB response at 2,048 B per tick | 1,474,560 B | 4,423,680 B |
| At 1 CU and 50 ms incremental query time per tick | 0.010 CU-h | 0.030 CU-h |
| At 1 CU and 750 ms per checkpoint statement | 0.150 CU-h | 0.450 CU-h |

With exactly one discovery every 54s from the start, apply the horizon window and final cron timing before estimating achievable rows. For 1,600/day uniformly distributed, about 21,917 slots mature before the stop even before allowing for the 120s window, late arrivals and missing data. 24,000 is an upper bound. Each occupied row is charged the full 768 B against the smaller of 7,000,000 B and KEEL_K3_MAX_BYTES. KEEL_K3_MAX_ROWS can only lower the 8,000 cap. Zero disables. No other writer should have INSERT privileges. These are enforced logical budgets. WAL, physical allocation and Neon billing are separate measurements.

Local PGlite sizing with 24,000 full-length mint and pool rows measured 216 B per heap tuple and 8,970,240 B for the table and both indexes, or 373.76 B/row. The separate first_seen_at/mint index measured 4,710,400 B at 34,189 simulated tokens (live planner estimate). Build it concurrently only after review, outside a transaction. Monitor its growth separately. The project already held roughly 7.91 GB. Recheck available storage and query plans before enabling.

Neon project consumption Dec 25–27 UTC was 84,533 + 86,058 + 92,239 = 262,830 CU-seconds (73.0083 CU-h), with 84,301,139,021 bytes public transfer. At that pace a 30-day month is 730.0833 CU-h. Even before storage and transfer, $60 would allow only $0.08218 per CU-h absent credits. The scenarios above are estimates, not Neon measurements or promises. Autoscaling, transaction overhead and suspension behavior affect actual billed CU-hours. No dollar headroom is assumed.

## Activation gates and stop

1. Review the proposed DDL, query plan, role grants, clock coverage, and actual Neon invoice forecast including existing workloads. Leave disabled if the $60 total is unverified. No auto-activation on merge.
2. After separate approval only, provision the proposed objects, verify the index and inspect a small bounded query plan. Production requires KEEL_K3_ENABLED=1, KEEL_K3_START_UTC (ISO UTC midnight), KEEL_K3_PROJECTED_MONTH_USD (positive and <=60 including pilot costs) and KEEL_K3_BUDGET_AS_OF (ISO UTC reviewed within 24 hours). The forecast is a manual budget attestation, not an automated billing integration. Renew only after checking actual consumption. Expiry pauses work without extending the original 72 hours.
3. The daily Research meter must exist, be unpaused for budget and show <=240 MB of the 250 MB allowance. K3 does not modify Research counters. It never claims the reserved margin is an atomic shared billing limit. Use the independent flag to stop if actual costs rise. The 750ms local statement timeout and failed lock acquisition skip the tick.
4. Compare hourly compute_unit_seconds and public_network_transfer_bytes against matched pre-pilot hours. Monitor physical growth with pg_total_relation_size. Report denominator, missed, observed and censored by horizon with the read-only query below. Check pool linkage, source mix, latency and held coverage before any model comparison. No automatic promotion, extension, cleanup or deletions.

~~~sql
-- Bind $1 to the original approved start, even after the pilot stops.
WITH run AS (SELECT $1::timestamptz AS started),
slots AS (
 SELECT t.mint,t.first_seen_at,h.minutes,
   t.first_seen_at+h.minutes*interval '1 minute' AS target,
   started+interval '72 hours' AS stopped
 FROM run JOIN tokens t ON t.first_seen_at>=started
   AND t.first_seen_at<least(now(),started+interval '72 hours')
 CROSS JOIN (VALUES (0),(15),(60),(360),(1440)) h(minutes)
)
SELECT minutes,count(*) AS eligible,
 count(k.mint) AS observed,
 count(*) FILTER (WHERE k.mint IS NULL AND target+interval '6 minutes'<=least(now(),stopped)) AS missed,
 count(*) FILTER (WHERE k.mint IS NULL AND target+interval '6 minutes'>least(now(),stopped)) AS pending_or_censored,
 count(*) FILTER (WHERE k.pool=a.pool AND a.pool IS NOT NULL AND k.cap_origin=a.cap_origin) AS comparable
FROM slots s LEFT JOIN k3_checkpoints k ON k.mint=s.mint AND k.first_seen_at=s.first_seen_at AND k.horizon_min=s.minutes
LEFT JOIN k3_checkpoints a ON a.mint=s.mint AND a.first_seen_at=s.first_seen_at AND a.horizon_min=0
GROUP BY minutes ORDER BY minutes;
~~~
