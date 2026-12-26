# Keel branch review

## Research experiment

Run from the repository root with Node 24.

```sh
node scripts/agent-lab/run-replay.mjs scripts/agent-lab/phase0.json 100 > /tmp/keel-replay.json
node scripts/agent-lab/lab.mjs apply trial.paper.sqlite '{"floor":6000,"revival":true,"tries":4,"scoring":false}' < commands.json
```

Use a separate journal per experiment and the same configuration when reopening it. See fixtures.mjs for synthetic commands. Only Research receives the experiment. Primary, the 80/85 thresholds, exit logic and the original A/A0 comparisons stay fixed.

The variants array compares all 24 B combinations, pairing scoreCard on and off. Age is measured on the pool. Revival permits over 24h with at least 12 buys in five minutes, buys exceeding sells, and $5,000 hourly volume. The ten-minute minimum remains. Compare two or four checks at least ten minutes apart within a 40-minute weak-flow window. These are opportunities for externally supplied checks, not an additional scheduler.

Compare $6k, $8k and $12k floors using overall and smallPumpSwap (first checked MC below $50k). The command uses 100 bps slippage each way plus existing fees. Repeat with 50 and 200 bps. This is a sensitivity assumption, not measured pool impact. The existing thin-depth exit can close a sub-$8k entry quickly. Review coverage, pending trades, matched outcomes and drawdown before comparing expectancy. The 16-lock export has no entry checks or subsequent price paths. Zero closed trades means unknown expectancy. Do not select a winner from these results.

The paper reviewer accepts SUPPORT, WAIT or VETO. WAIT cannot open a position. Broker snapshots expose the distinct closed Research mint count. Lesson eligibility requires 20 distinct closed mints with realized outcomes, an independent holdout pass and human approval. No automatic policy changes.

## Dashboard verification

- Current GMGN observations expire after two minutes. Holder fallback tries configured Birdeye, Jupiter and GeckoTerminal. The feed limits new lookups to one mint per request and caches results for a minute per process. Some rows can remain unavailable until a later refresh. Token details request missing counts directly.
- Verify GMGN insider is labeled as a composite. Zero is a reported value, not evidence that insiders are absent. Largest non-pool share estimates the largest owner in the returned top accounts after known pools and vaults are excluded. Unknown vaults may distort the estimate.
- Verify primary liquidity against the deepest positive USD pair with the mint as base on Solana. Only the matching full-report market can supply lock percentage. Missing or unsupported values remain unavailable. Provider reports are not independent on-chain verification.
- 0075 is additive. Reads calculate the fields without requiring the new columns. There is no persistence job or backfill. Legacy risk checks retain their original inputs. No live provider credentials are needed for fixture tests.
- Before release verify actual provider payloads, quota usage, mobile link layout and the soak gates. Check lock capture, standard-source quote coverage separately from held review locks, and Neon transfer against the release baseline.
