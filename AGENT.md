# Agent section

Keel lives at /. The paper agent lives at /agent and runs independently through /api/cycle. Keep old Vercel and Actions crawler schedules off unless deliberately re-enabled. Deploys do not auto-run the old migration suite. The additive 0073 migration has already run on production Neon.

## Decision trail

Scan lists the last 18 candidates at most. Market checks and the score breakdown use the same functions as the decision engine. Up to six pending candidates reserve space for another quote in the next ten-minute scan, for four total checks within an hour. The original source is preserved. Only fresh wallet evidence qualifies for the lower threshold. A new discovery can bring back a previously dropped mint.

## Validation

npm run test:agent uses an isolated embedded database. After npm run build, run KEEL_DEMO=1 ALLOW_PGLITE=1 npm start -- -p 3135 locally and node test/mobile.mjs. No production keys are required for this demo.


Inspired by [Omo's process](https://github.com/omotrades/omo/blob/main/PROCESS.md). This is an independent implementation. An 80-second lease with a 90-second start guard serializes cycles. Every two minutes, mark open positions first. Every ten minutes, discover from the first two selected wallets' recent native SOL swaps and latest Solana DEX profiles. Wallet counts measure distinct sources. No wallet ranking. DEX profiles are promotional and incomplete. Only 18 candidates, two safety lookups and one AI review per discovery pass. Twelve reviews per UTC day, each with up to four model attempts. Provider retries may consume quota. The journal and updated state commit together. A SHA-256 digest of the exact snapshot preserves the link to a decision for inspection. It is neither on-chain nor independently timestamped.

This is a new paper cohort. The 70–100 points are an explicit liquidity, flow and volume rubric, not historical Keel confidence or a probability. See src/lib/rules.mjs for thresholds. Outcomes use price after 1% assumed costs per side. A 2x market-cap observation while open is stored separately. Legacy lifetime Intel statistics remain in Neon. No post-exit monitoring. Missing quotes freeze marks and stop entries. Fills assume execution at sampled prices and cannot model gaps, taxes, failed sells or market impact. No returns are promised.

## Product validation
Start with a paid read-only decision journal, explainable rejection alerts and liquidity warnings. Validate on forward paper results across multiple weeks before monetizing. Compare net return, drawdown, fill failures, coverage and cost against a no-AI baseline. Add access control, per-user isolation and opt-in alert delivery before selling subscriptions. The current dashboard is shared and read-only.
