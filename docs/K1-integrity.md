# K1 evidence boundaries

On the read-only public lock book, the four exact (mint, locked_at, peak_at) matches in integrity.ts took mean peak gain from 1,402.47% over 1,372 rows to 172.80% over 1,368. These are raw book counts before dashboard filters. This excludes a suspect episode from statistics, it does not reconstruct its true maximum. Preserve the original next-lock boundary in replay. Manual SQL against raw tables must apply the same exclusions. No mint blacklist or arbitrary gain limit.

New locks require GMGN observation within the preceding 15 minutes, including the lock instant. A+ requires evaluation by lock. Summary shows timestamped later values separately in postLockBackfill. Upserted A+ rows cannot always prove the original state. Missing proof remains null. Historical exports with no matching current episode with proven timestamps withhold GMGN fields. A later score-history observation is a proxy with its observation time, never a recovered entry. The frozen agent and independent Pipzo baselines are outside this cleanup.

T15 requires observed survival to count alive. One other vote with a missing price and known baseline can use the existing price fallback. Two independently observed votes can still qualify. The T60 follow-up remains scheduled.

## Server FDV audit

Source locations at ff7d37d, unchanged in K1. These paths can still put FDV in a cap field.

| File | Lines | Input |
| --- | --- | --- |
| src/lib/market.ts | 272, 275, 775 | DexScreener best and alternate pairs, GeckoTerminal |
| src/lib/price-drift.ts | 31 | DexScreener |
| src/lib/capture/parsers.ts | 104, 159, 204 | DexScreener, GeckoTerminal, Jupiter |
| src/lib/logic/external.ts | 122 | metadata |
| src/lib/market-fallback.ts | 63, 355, 405 | Jupiter, GeckoTerminal, Birdeye |

The browser rejects FDV-only data. Three live DexScreener pairs (PERPI, UMBERFINCH, VOUCH) had valid caps identical to FDV. SHAKR had no pair in this batch. FDV-only rejection was tested with a fixture. Before changing ingestion, log source and value type prospectively and compare missing coverage by provider. Never silently reprice existing entries.

## K3 proposal only

Use a deterministic first-seen UTC cohort across selected and rejected tokens. Cap intake at 1,600 distinct mints/day, report overflow and selection bias. Reuse the intake snapshot at T0. At +15m, +1h, +6h, +24h take one same-pool observation within two minutes of target. Batch due mints, prefer existing contemporaneous observations and use free batch requests only on gaps. No intervening token polls. Enforce unique (mint, first_seen, horizon), one attempt per slot. Missing, late and changed-pool quotes stay unresolved with a reason. Report eligible, observed, missing, pending and skipped separately.

| Capacity assumption | Per UTC day at steady state | 30 days |
| --- | ---: | ---: |
| Checkpoints including T0 | 8,000 | 240,000 |
| Additional quote slots | 6,400 | 192,000 |
| 512 B compact payload + estimated 256 B tuple/index overhead | 6,144,000 B | 184,320,000 B |
| Transfer allowance at 1,024 B per slot including scheduling | 8,192,000 B | 245,760,000 B |

Decimal MB. At 7.84 GB starting storage this projects 8.02432 GB before other growth, bloat or WAL. Keep mint, pool, target, actual observation timestamp, provider, price, genuine cap, depth, volume, flow, missing mask and version. No raw JSON. Measure physical relation growth and network consumption in a bounded pilot. Cap global writes to 8,000/day even during rollover. Stop admitting new slots if projected incremental storage exceeds 7 MB/day, transfer exceeds 10 MB/day, shared Research usage would exceed 250 MB/day or projected total Neon bill exceeds $60/month. Fail closed without current metering. Storage estimates alone cannot certify the bill. Review after 30 days before extending. No historical deletes.

Validate on time-ordered unseen mints with outcome windows completed before training cutoff. Compare coverage and class balance for rejected and selected cohorts, include downside and upside separately. If upside AUC stays below 0.55 after 14–30 days, do not promote an upside model.
