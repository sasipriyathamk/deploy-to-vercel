# Evidence visibility V — staged presentation contract

This batch is read-only presentation. Numeric predictions are not shown on live canonical, legacy V0.1/V1 pages or public polling APIs: the old v3 loader selected the latest score row without a frozen point-in-time quote/source/pool lineage. Archive/research engine and internal callers remain unchanged. The public V1 payload exposes null `forecast`, null `v01Signals`, and `forecastStatus: withheld_unverified_anchor`; no default probability substituted. V0.1 public detail has the same abstention notice; historical empirical cohort calculators remain internal. No change to locks, scoring, eligibility, real money, or providers.

## Shared market vocabulary

Current V-only code reads the existing ResearchObservation and token detail. A stored headline selection can come from tokens, Intel live or an undated lock fallback. A direct research receipt is independent: compare mint/pool/provider, observed time and received time; equal value and price clock corroborate but do not prove that the headline came from that receipt. If the numbers or clocks differ, present them separately. Recent/older/stale means age of the specific recorded clock, not proof of model eligibility or an executable quote. Unknown or absent fields are unknown; quarantine sample cap means comparisons withheld. Do not substitute FDV or inferred supply for actual market cap. Frozen lock / Intel entry / first-seen is the ratio's basis; show the amount and known basis event time as separate from its quote time. A stale/unknown current ratio is a stored historical comparison, not a live return or a trade recommendation.

## After Q/E schema and exact code are verified (not read by this standalone V patch)

| Field from backend | User-visible interpretation | Missing/invalid behavior |
|---|---|---|
| `tokens.market_receipt` validated by Q's `validMarketReceipt` and `trueMarketCap`, plus `mcap_at` | Market field's exact source, pool/token scope, mint/base mint, cap origin, source clock kind, observed/received timestamps. `provider_received` means retrieval clock only, not trade event time. Match actual displayed value with receipt; never attach a receipt from an unrelated storage lane. | Unverified provider lineage, retain raw contextual stored value separately; no fallback numeric prediction. |
| `first_seen_received_at`, `first_seen_quote_at`, `first_seen_at` | First event, receipt ingestion, first stored quote recorded separately. | Legacy NULL shown unknown; not retrospectively inferred. |
| `tokens.checkpoint_observations` written by E | `baseline`, `observed`, `late`, `missed`, `unknown`, `duplicate`, `early`; display recorded target, actual source observation and stored timestamp, basis (price/market cap). Counts are only those with durable status receipts; not all checkpoints. | No recorded state => Unknown (not missed, zero or green). A duplicate/repeated retrieval never establishes new market movement. |
| `conf80_locks.entry_market_receipt` | Frozen entry observation lineage, not current quote. | Unknown legacy; do not reconstruct from later price. |
| `current_receipt_at`, `peak_price_observed_at`, `peak_mcap_observed_at` | Current receipt observation timing, exact peak separately for price and market cap. Candle `peak_at` is start of completed bucket, not the time the exact peak occurred; label bucket basis only when known. | Unknown, no invented precision. |

Integrate only after Q/E actual migration/schema/read semantics pass. Extend existing bounded per-mint query rather than adding per-card network or unbounded queries. Use shared UI formatter and helper from Q rather than independent field parsing. Use discriminated state with null checks. Include fixtures for exact matching, separate Intel/token clocks, missing/legacy NULL, future/conflicting timestamps, cross-pool/wrong base, stale/duplicate, FDV, quarantined/capped, late/missed vs unknown, bucket peak vs exact observation. Browser verify 390/1280 after integrated build; production latency requires live bounded plan evidence, not fixture timing.

## Wallet counts — one dictionary, not one coerced count

- Canonical Evidence / Research Brief: selected 7/30/90d event-time window, dated successful retained buy receipts, distinct current-directory wallets inclusive of disabled and sniper-source; current enabled non-sniper is a separate subset. Same canonical `walletHistory` on both screens, not visible page row count. Capped receipts use ≥. Missing read is unavailable, actual zero receipts is zero. Earliest only page 1 uncapped and known valid date; signed native SOL delta is not spend/holdings/profit.
- Live: enabled-wallet buy receipts received over last hour by ingestion time, currently enabled membership; late backlog can appear. Snapshot as-of disclosed. This is not distinct buyers or last-hour trade time.
- Smart observations: bounded two-hour event-time receipt sample; distinct buyers separate from any-side participation, successful and event<=ingest, when known parser timestamp<=as-of; cap lower bounds, unknown parse clock disclosed. Previous hour withheld if cap prevents coverage.
- Provider market 1h buys/sells are not tracked-wallet activity; price clock is context only if independent flow clock absent. Market-wide pair/scope not presumed beyond source evidence.
- Existing signature-primary-key collector may omit multiple wallet/mint legs; neither UI count nor receipt mutation reconstructs history.

Health liveness is not completion: process timestamp or HTTP success alone cannot prove coverage; use completion receipt and expected cadence; degraded/missing evidence => amber/unknown, failure proven => red. Health owner implements separate gate, this change does not touch those queries.
