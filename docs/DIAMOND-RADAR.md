# Diamond Radar
## Scope
The new `/diamond` view connects current locks, first-lock ledger, Fresh sessions and available archive revisions by mint. The existing confidence and NCDR gates, sticky lock statistics, wallet discovery and provider budgets are unchanged. Radar is a research tool.
## Evidence
- Momentum: a 1-minute persistent 1.3, 1.6, 2, 3, 5 or 10 multiple with no sample gap over 15 minutes.
- Migration: verified curve entry and a subsequently observed PumpSwap pool.
- Survival: dip of at least 20% followed by two timely samples reclaiming the lock or pool baseline.
- Revival: higher volume pace (5-minute volume divided by 1/12 of hourly volume), meaningful activity and retained liquidity. Older tokens can qualify at 3x pace or above.
- Second wave: reclaim within 10% of a previous sampled double after a 30% correction.
- Wallets: observed distinct recent tracked buyers, returning buyers and smart-tagged count changes. These are observations of demand, not wallet profitability estimates.
- Social: observed website, X, Telegram, CTO, DEX paid, saved FOMO and independently classified posts when available. Link presence does not establish organic attention. No extra paid provider requests.
- Distribution: a 30% sampled peak decline with declining depth or selling pressure. Safety and stale/conflicting quote flags remain distinct.
Opportunity is an exploratory score from recent independent event families and observable trading/holder evidence. Coverage and risk are independent. No fallback from confidence to social points. No automatic trade or notification action.
## Collection and constraints
Existing live refresh reads seven-day locks and rotates up to 30 extended targets at 4-hour (to day 30), 12-hour (to day 90) eligibility, and hourly Fresh eligibility. Actual cadence depends on provider availability and deadline. Persistent event snapshots are insert-only and de-duplicated. A recent live observation may become a prospective study entry, whereas replay evidence never becomes a prospective entry. Compact market samples are 5m/30m/4h buckets by lock age. The board limits the scope to the 600 most recently observed retained mints, limits source history, caches reads for 45s and shows at most 24 recent events per mint; no provider calls from UI. Storage growth and query latency need monitoring on production volumes.
## Validation
Forward study follows the first prospective signal for each mint and catalyst, newest 500 in eligible lock band. Entry quote may be up to 5m old. Only follow-up after actual capture counts. Report 15m/1h/6h/24h quote coverage, sampled peaks, drawdown, target hits, gaps and below-$5K events. Markets are sampled, quotes do not prove executable prices. Missing evidence is unknown. Keep observation-only until at least 500 future locks, including at least 100 candidate signals; compare time-split matched MC/age/venue cohorts and missed/dormant tokens. Then fit weights and evaluate independently before any change to alerts or gates.
## Gaps being tracked
Buyer Quality v2 enrolls continuously with prospective post-lock receipt checkpoints; old study retained. Fresh historical recovery remains separate from the latest quote state. Omega removes confidence-derived public research credits and makes direct evidence coverage explicit. Archived quote history may be incomplete; historical data cannot establish an uninterrupted trading path. Pair-level associations are available in the study for repeated tracked-wallet combinations; wallet profitability inference, independently verified social/narrative events (including external CTO, paid-promotion timing), historical data beyond available archives and size-specific executable exit quotes remain research extensions.
