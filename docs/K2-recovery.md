# K2 · Stored evidence and prospective quote provenance

Branch base e0b1ed8. Read-only SELECTs on fragrant-voice-97386557 / br-silent-boat-biorpo1l / neondb. No historical backfill. The draft adds an Evidence-only query and prospective metadata on existing write paths. No migration, new provider, scheduler or trading change.

## What can be recovered

The 1,372 lock cohort uses locked_at before 2026-12-28 05:20 UTC, matching the 10:50 IST baseline. Counts are mutually exclusive per field. Timestamps and data availability are evaluated when queried. This is a re-read of a changing database, not a reconstruction of everything visible at 10:50.

| Gap | n | at_lock | pre_lock_older | post_lock | missing |
|---|---:|---:|---:|---:|---:|
| Entry liquidity null | 190 | 155 | 29 | 6 | 0 |
| Missing GMGN timestamp, each of safety, momentum, flow | 74 | 0 | 66 | 8 | 0 |
| Late GMGN timestamp, each of safety, momentum, flow | 532 | 0 | 226 | 306 | 0 |

1,182 existing non-null liquidity values plus 155 recoverable observations gives 1,337/1,372 (97.45%) potential coverage. 35 remain unresolved at lock. Score history covers 151. Source-verified capture fields add 4 unique cases. The freshest eligible winners are 142 history and 13 capture values. No lock-kind snapshot is assumed available at lock. All 292 prior GMGN readings for the two gap cohorts were too old. The 314 post-lock observations per score are context only. Do not sum these three scores as independent locks.

The resolver ranks each missing lock field independently, preferring the latest eligible observation in the inclusive 15-minute window, then the latest older observation, then the earliest later one. It never copies current token values into lock fields. A+ is outside the resolver. A zero score is valid. Nonpositive prices, caps and liquidity cannot fill holes. The capture source must match snapshot, mint, source, landed value and actual fetch timestamp. A pre-lock fetch completing after lock is excluded. Quote prices and caps from past snapshots can include FDV and do not establish executable liquidity or same-pool continuity.

For token-level gaps use the latest stored observation with its own timestamp. With no lock there is no valid relative clock. A recovered token observation then has a null class displayed as “no lock”, distinct from missing evidence. Keep the output out of all ranking, lock and summary inputs.

## Seen and price coverage

Fixed first-seen window [2026-12-22 05:20, 2026-12-28 05:20) UTC. At 14:05 IST the live re-read contained 9,352 tokens vs 9,348 supplied. In-place production refreshes and late arrivals prevent exact retrospective reconstruction. No change in these counts can be attributed to this draft.

| Field | Missing on re-read | Positive history available at read |
|---|---:|---:|
| Price | 3,361 | 1,005 |
| Cap | 3,358 | 1,020 |
| Liquidity | 6,875 | 3,524 |

These are history-only availability checks before additional capture evidence. 2,525/2,525 seen tokens were sniper-held with no last check and no T0 check. The intake hold returns before scheduling enrichment, and runT0 also checks the hold. This is evidence of skipped enrichment, with no recorded failed T0 for this cohort. 752 had positive history for each market field. Show only existing stored evidence and leave the hold untouched.

1,985 unknown price clocks supplied, 1,974 on re-read including 1,903/2,512 candidates. Zero historical repairs. A non-null price with no price_at stays explicitly unknown even if another source displays a recent cap.

## Prospective writers

All omitted public.tokens price clocks were in src/lib/pipeline.ts on e0b1ed8. Each now uses observedPricePatch. The Drizzle mapping exposes the existing price_at column from migration 0027.

| Base line | Writer |
|---|---|
| 314 | marketPatch for enrichment, checks, refreshes and revivals |
| 907 | runTradeRecheck archived path |
| 1510 | runArchiveAndRevive without revival |
| 1521 | runArchiveAndRevive with revival |

Keep provider retrieval time through cache hits and partial fallbacks. A manual revival that reuses a stored price does not write it again. Missing, invalid or future clocks cannot stamp prices. live/step.ts:291 and omega/refresh.ts:68 already wrote clocks. The former now distinguishes partial price clocks from observation times. Separate pipzo.tokens and keelo tables are outside public.tokens.

New market snapshots carry capOrigin (provider.marketCap, provider.fdv, or dexscreener.estimatedSupply). The source follows the winning cap through fallback merges, including alternate Dex pairs. Existing market cache, checks and research evidence carry the tag when those payloads are saved. Capture provider parsed JSON uses cap_origin. Omega emits a compact batch observation log. Price drift attaches origin to mismatches. Cache replacement and log retention limit availability. There is no immutable per-lock provenance guarantee. Legacy mcap_source='token' cannot establish cap type.

## Budget and verification

Only one extra parameterized SELECT on an explicit Evidence request. Seven projected fields maximum. The detail query also returns one timestamp-unknown boolean. No additional list queries or polling. The Neon plan for PERPI showed token and lock primary keys and token_score_history_mint_idx scans. The capture paths have mint and (snapshot_id, source) indexes. Across the newest 32 locks, 11 had gaps. Estimated JSON averaged 261 bytes per page, maximum 858 bytes in the sample, including diagnostic identifiers. Allow 3 KB per Evidence visit including protocol overhead, or roughly 3 MB per 1,000 visits. This is a planning estimate. Traffic, cache payload growth, compute wakeups and total monthly billing still require metering. No change to the Research cap.

Local verification included PGlite timestamp boundary, capture retry, missing data, price clock and cap precedence tests. The capture-worker assertion also failed on clean e0b1ed8. A missing GMGN key produces a provider error and the fallback cache answers successfully without a value. The test now asserts both source statuses, the missing value and the key failure reason. Production capture status logic is unchanged.
