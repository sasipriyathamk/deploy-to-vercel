# Research desk v0.1 — descriptive, not a trading model

Opt-in route `/?lane=research`, linked from Live, plus read-only condition card on canonical token overview. Live data selection, engine status/confidence, filters, wallet history, lock/scoring/eligibility and all provider/cron settings remain unchanged. No prediction probabilities, entry signal, STRONG/REJECT model, outcome leakage, or wallet ranking.

## Evidence and scope
- Newest 150 retained tokens first seen in seven days, limited **before** receipt joins; 151 sentinel marks the cohort capped. Includes observed held and below-floor tokens as research facts, not Live eligibility. Filters and sorting only inside this sample, before 20-per-page pagination. Existing Live search remains for its own whole-store eligible list. Source: stored tokens, locks, lifecycle, latest bounded checks, and quarantine; no provider call.
- Per token newest 16 check receipts in 72h (17 sentinel). Existing `inspectQuote` and `summarizeObservations` direct DexScreener marketCap/pool/source-clock/received-date rules; quarantine 101 sentinel withholds uncertain market comparisons. Checks and quarantine constrained by mint/time using existing indexes. Lifecycle read by mint and stored update time; extract only bounded milestone timestamps (up to 500, otherwise decline event inference). No full raw JSON or unbounded history result. 
- Current cap/liquidity filters only from recent direct quote (≤15 minutes); 15–60 min older, >60 stale, missing/invalid/conflicting unverified. Stale fact may still be shown with its timestamp, never presented as current. Comparisons need distinct same-pool/provider observations and latest valid receipt. Sampled peak/drawdown require at least two comparable points; no ATH claim. An observation as-of is query time and not reconstructable historical backtest.
- Current confidence values and engine lock status are stored existing pipeline facts; disabled/sniper role and wallet history remain separate. No new score interpretation. Lifecycle state is used for label only if updated within 60 minutes, after receipt arrival, exact matching cap; wave/recovery counts shown as dated stored history, not current proof. Missing/future/malformed evidence is withheld.

## Versioned display labels (not predictive)
Priority order with recent direct quote required; stale or missing → Unverified. Thresholds reuse documented existing lifecycle constants 15% new peak and 20% fresh dip as descriptive observed moves, not new eligibility:
1. Failed — current matched dead stage + dated endedAt matching a dead milestone after first seen/lock and no later recovery. Recorded adverse condition, not permanent outcome. Matched dead without valid evidence → Unverified.
2. Reclaim watch — matched cooling state with ≥15% positive same-pool move; bounce recorded, not confirmation of recovery.
3. Reclaim observed — matched survived_dip state + positive recovery count and dated recovery event not superseded by dead; stored recovery may be floor bounce, not full prior high.
4. Expansion observed — ≥15% current/previous distinct same-pool cap rise.
5. Cooling — matched cooling or ≤−20% comparable cap move.
6. Holding — matched active lifecycle; not current wallet holdings.
7. Building — matched watching lifecycle.
8. Unverified — all other cases. No inference from missing evidence.

Filters: current confidence (existing bands), recorded lock / no lock / historical hold, observed condition, quote freshness, recent direct cap bands, direct liquidity relative to existing $8,500 as descriptive only, observed same-pool move, sampled peak cap and sampled drawdown. Nulls sort last; filter unknown explicit. Page count reflects only bounded cohort. Advanced selections visibly summarized and URL-resettable. Existing entry cap and gain/peak table remain on Live: cross-source or historical entry gain filters are deferred until verified common-source baseline and outcome receipts exist. No live empirical prediction or upside claim; available OOT research remains offline.

Production gate: offline fixture tests and responsive UI are not production latency. Verify actual query plan/latency on existing indexed DB before later deployment approval, and audit no provider calls/changes. No migration or configuration change.
