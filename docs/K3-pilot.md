# K3 · Three-day observation pilot for quant review

**Disabled draft.** The proposal in [db/proposals/k3-checkpoints.sql](../db/proposals/k3-checkpoints.sql) is outside migrations. No live DDL, environment changes, commercial data calls, extra cron or changes to trading, scoring or selection. The review must precede any activation.

## Sampling contract

- The population is all public.tokens first seen during a 72-hour window starting at UTC midnight. Include seen, held, rejected, unselected and locked tokens. A mint discovered late does not get a new clock. first_seen_at can be transaction time before ingestion, so T0 coverage can be poor. Preserve that denominator.
- The existing parse callback runs after a successful leased queue drain. Only missing slots are eligible. T0 opens at discovery for five minutes. The +15m, +60m, +6h and +24h windows last exactly 120 seconds. Endpoints are inclusive. Skips and slow drains lose coverage.
- In open windows only, use free DexScreener Solana batches, up to 30 exact base mints per request, two sequential requests per UTC two-minute bucket, 3s timeout each. A unique claim survives cold starts. A 429 stops the batch and adds an append-only cooldown receipt for at least five minutes or longer if Retry-After requires it. No network wait inside a DB transaction. The quote clock is response receipt, not trade time. Recheck the window and quota before insert. Prefer the deepest valid pair at T0 and require the anchor pool when known. A positive marketCap takes precedence over FDV.
- Only after close, retry missing slots from stored evidence for four minutes. No external calls for expired slots. Reads cap at 64 per horizon and 128 total per pass, with up to 60 live and 64 stored inserts subject to the same daily quota. No pending rows.
- Take the earliest positive, origin-tagged price and cap. Sources are GMGN rank history (market_cap), K2 capture source rows, token checks and the Dex market cache, using the observation clock. Reject mixed timestamps, untagged or estimated supply caps and invalid amounts. GMGN info/watch uses price times supply and is excluded. Cap origin is stored as cap_origin alongside provider. A cache hit never implies a new observation. Only known pool matches may follow a known T0 pool. When T0 or its pool is absent, keep observations for coverage only. For return analysis require a T0, identical non-null pools and compatible cap definitions. Use price ratios for price returns. Do not score FDV as circulating cap.
- status_at_read is operational context at collection. locked_by_observation uses the available current lock timestamp. Neither is a safe pre-entry model feature. Relocks can obscure earlier locks. Compare groups using immutable timestamps only.
- No pending placeholder or historical UPDATE. A transaction-scoped advisory lock serializes pilot writers, with the quota query in a separate statement under READ COMMITTED. Unique (mint, first_seen_at, horizon_min) and ON CONFLICT DO NOTHING protect replay. A missed window is an absent row, never a zero return. Logs contain per-tick due, observed, inserted and capacity. Do not sum due across overlaps.

## Cost model

| Quantity | UTC day | 72 hours |
|---|---:|---:|
| Existing 2-minute ticks, maximum scheduled | 720 | 2,160 |
| Added scheduled invocations | 0 | 0 |
| Dex requests at maximum | 1,440 | 4,320 |
| Steady-state ceiling at 1,600 discoveries/day and 5 observations | 8,000 | 24,000 |
| Hard writer admission using 768 B charged per insert | 6,144,000 B | 18,432,000 B |
| DB response scenario at 4 KiB per tick | 2,949,120 B | 8,847,360 B |
| At 1 CU and 50 ms incremental query time per tick | 0.010 CU-h | 0.030 CU-h |
| At 1 CU and three 750 ms sampling statements per tick | 0.450 CU-h | 1.350 CU-h |

With exactly one discovery every 54s from the start, apply the horizon window and final cron timing before estimating achievable rows. For 1,600/day uniformly distributed, about 21,917 slots mature before the stop even before allowing for the 120s window, late arrivals and missing data. 24,000 is an upper bound. Each occupied row is charged the full 768 B against the smaller of 7,000,000 B and KEEL_K3_MAX_BYTES. KEEL_K3_MAX_ROWS can only lower the 8,000 cap. Zero disables. No other writer should have INSERT privileges. These are enforced logical budgets. WAL, physical allocation and Neon billing are separate measurements.

Local PGlite sizing with 24,000 full-length mint and pool rows measured 216 B per heap tuple and 8,970,240 B for the table and both indexes, or 373.76 B/row. The separate first_seen_at/mint index measured 4,710,400 B at 34,189 simulated tokens (live planner estimate). Build it concurrently only after review, outside a transaction. Monitor its growth separately. The project already held roughly 7.91 GB. Recheck available storage and query plans before enabling.

Neon project consumption Dec 25–27 UTC was 84,533 + 86,058 + 92,239 = 262,830 CU-seconds (73.0083 CU-h), with 84,301,139,021 bytes public transfer. At that pace a 30-day month is 730.0833 CU-h. Even before storage and transfer, $60 would allow only $0.08218 per CU-h absent credits. The scenarios above are estimates, not Neon measurements or promises. Autoscaling, transaction overhead and suspension behavior affect actual billed CU-hours. No dollar headroom is assumed.

## Activation gates and stop

1. Review the proposed DDL, query plan, role grants, clock coverage, and actual Neon invoice forecast including existing workloads. Leave disabled if the $60 total is unverified. No auto-activation on merge.
2. After separate approval only, provision the proposed objects, verify the index and inspect a small bounded query plan. Production requires KEEL_K3_ENABLED=1, KEEL_K3_START_UTC (ISO UTC midnight), KEEL_K3_PROJECTED_MONTH_USD (positive and <=60 including pilot costs) and KEEL_K3_ATTESTED_AT (ISO UTC reviewed within 72 hours, legacy KEEL_K3_BUDGET_AS_OF accepted when absent). The forecast is a manual budget attestation, not an automated billing integration. Attest at start to cover the whole pilot. Check consumption daily. Expiry pauses work without extending the original 72 hours.
3. The daily Research meter must exist, be unpaused for budget and show <=240 MB of the 250 MB allowance. K3 does not modify Research counters. It never claims the reserved margin is an atomic shared billing limit. Use the independent flag to stop if actual costs rise. The 750ms local statement timeout and failed lock acquisition skip the tick.
4. Compare hourly compute_unit_seconds and public_network_transfer_bytes against matched pre-pilot hours. Monitor physical growth with pg_total_relation_size. Report denominator, missed, observed and censored by horizon with the read-only query below. Check pool linkage, source mix, latency and held coverage before any model comparison. No automatic promotion, extension, cleanup or deletions.

The proposal also permits at most 720 claim and 720 cooldown receipts per day. At an estimated 256 B each including indexes this adds up to 368,640 B/day, giving 6,512,640 B/day total estimated storage. Actual egress depends on batch size. Measure before accepting the budget. No claim that pausing Pipzo already saved money.

## Acceptance and simulation

Run [coverage](../db/proposals/k3-coverage.sql) after 72 hours. Require at least 60% of all fully elapsed slots and 50% of eligible seen tokens with comparable T0 and +60m. Both denominators must be positive. A return requires identical nonempty pools and matching cap definitions. Report censored slots separately. Status is the status at audit time, which may differ from discovery. Coverage alone does not establish predictive value.

[Read-only simulation](../db/proposals/k3-simulation.sql), 26 Dec 09:14:17 to 27 Dec 09:14:17 UTC 2026, used 1,394 discoveries including 1,113 seen. Matched ingestion clocks on 1,282 buys. Assume immediate visibility on the other 112. With regular ticks and three seconds allowed for response and persistence, 1,148 T0 slots, 6,643/6,970 total slots (95.3%) and 912/1,113 seen pairs (81.9%) are reachable by time. Folding all horizons onto one steady-state day gives 720 first-attempt requests, busiest tick 28 mints.

| Assumed valid quote probability per reachable slot | Overall | Seen comparable pairs at 90% pool and cap continuity |
|---|---:|---:|
| 80% | 76.2% | 47.2% |
| 90% | 85.8% | 59.7% |

These scenarios assume independent quote success at each endpoint. Neither success probability nor same-pool persistence was measured historically. The low case fails. No stored recovery credit, retries, parse drift, throttling or dropped ticks are modeled. Never accept projected results as observed coverage.
