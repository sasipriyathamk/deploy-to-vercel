# Omega Score v1

Omega ranks tokens for human review. Its thresholds are provisional. A score of 80 does not imply an 80% chance of a profitable trade.

## Data path

The server renders /omega from the same read model as GET /api/omega. Results are sorted and filtered across the full cohort, then paged in groups of 30. Coverage counts describe the entire cohort. The visible dashboard refreshes every 20 seconds. The shared response may be cached for ten seconds. Source providers keep their own schedules. Pausing the dashboard leaves upstream collection running.

A single SQL statement reads successful buys with a block time in the last 24 hours from currently enabled wallets. The mint must have a Keel token record with a first-seen timestamp. The observed count is the number of distinct eligible mints, including pending and risky rows. Transfers, failed transactions, unknown block times, purged tokens and untracked wallets cannot enter. Distinct addresses may be controlled by the same person.

The reader selects up to eight recent completed captures and one hour of rank readings. It compares valid market timestamps across Keel, Intel, locks and stored captures. Last checked time is a proxy for token confidence and liquidity freshness. Providers may carry forward previous values. The reader excludes future observations and never uses peak gains or eventual wins. Private wallet addresses, review notes and post bodies stay on the server.

## Point budget

| Input | Maximum | Calculation |
| --- | ---: | --- |
| Tracked demand | 20 | Six per distinct buyer in 30 minutes up to 18, plus up to two distinct buyers over 24h. Subtract four per distinct seller over 30 minutes up to 16. Floor at zero. |
| Confidence | 15 | Round current Keel confidence times 0.15. |
| Buyer quality | 30 | Halve each existing factor. Compare holders and smart tags against the 25–35 minute baseline. Include buy share, bots, bundlers and top ten concentration. |
| Distance | 10 | Current market cap divided by first seen. From 0.5× through 1.5× earns 10, through 2× earns 6, below 3× above that earns 2. Other values earn zero. |
| Liquidity | 10 | One point per whole percent of cap, capped at 10, zero under $5K. |
| Deepnets | 10 | A manual clean review earns 10 with safe liquidity or 6 if unverified. |
| Public posts | 3 | One per distinct confirmed mint URL published and seen within 24h. Alias matches and undated posts cannot earn points. |
| FOMO | 2 | One per pre-lock author in the latest recent lock snapshot, up to two. |

Coverage sums the weights with usable inputs. Missing inputs earn no credit and the total is never rescaled. A numeric result requires at least 50% coverage, a first-seen cap and a price no older than 20 minutes. Market factors expire after 20 minutes and positive manual reviews and social evidence after 24 hours. Negative manual warnings remain until revised.

Dangerous or unsafe reviews and thin liquidity cap scores at 29. Other risk warnings cap at 59, including a move from $30K to $300K. Priority requires at least 70, two recent buyers, a complete fresh buyer reading, known liquidity and a recent clean review explicitly marking liquidity safe. Social activity measures attention only.

## Validation

Run npm test -- tests/omega.test.ts tests/buyer-quality.test.ts. Check a row against its token page at the same observation time. Inspect stale, missing and conflicting signals. This version computes current rankings on demand and has no score history. Before claiming predictive value, freeze timestamped observations prospectively and compare fixed-horizon returns, drawdown and missing outcomes against Keel confidence alone on later days. Keep existing locks and alerts independent.
