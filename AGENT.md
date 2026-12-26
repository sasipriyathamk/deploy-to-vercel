# Agent section

Keel lives at /. The paper agent lives at /agent and runs independently through /api/cycle. Keep old Vercel and Actions crawler schedules off unless deliberately re-enabled. Deploys do not auto-run the old migration suite. The additive 0073 migration has already run on production Neon.

## Decision trail

Scan lists the last 18 candidates at most. Market checks and the score breakdown use the same functions as the decision engine. Up to six pending candidates reserve space for another quote in the next ten-minute scan, for four total checks within an hour. The original source is preserved. Only fresh wallet evidence qualifies for the lower threshold. Only a distinct Keel relock creates another episode.

## Validation

npm run test:agent uses an isolated embedded database. After npm run build, run KEEL_DEMO=1 ALLOW_PGLITE=1 npm start -- -p 3135 locally and node test/mobile.mjs. No production keys are required for this demo.


Inspired by [Omo's process](https://github.com/omotrades/omo/blob/main/PROCESS.md). This is an independent implementation. An 80-second lease with a 90-second start guard serializes cycles. Every two minutes, mark open positions first. Every ten minutes, admit only public.conf80_locks. The two selected wallets only provide fresh buy evidence for the score threshold. No wallet ranking. DEX requests only enrich known mints. Only 18 candidates, two safety lookups and one AI review per discovery pass. Twelve reviews per UTC day, each with up to four model attempts. Provider retries may consume quota. The journal and updated state commit together. A SHA-256 digest of the exact snapshot preserves the link to a decision for inspection. It is neither on-chain nor independently timestamped.

This is a new paper cohort. The 70–100 points are an explicit liquidity, flow and volume rubric, not historical Keel confidence or a probability. See src/lib/rules.mjs for thresholds. Outcomes use price after 1% assumed costs per side. A 2x market-cap observation while open is stored separately. Legacy lifetime Intel statistics remain in Neon. No post-exit monitoring. Missing quotes freeze marks and stop entries. Fills assume execution at sampled prices and cannot model gaps, taxes, failed sells or market impact. No returns are promised.

## Product validation
Start with a paid read-only decision journal, explainable rejection alerts and liquidity warnings. Validate on forward paper results across multiple weeks before monetizing. Compare net return, drawdown, fill failures, coverage and cost against a no-AI baseline. Add access control, per-user isolation and opt-in alert delivery before selling subscriptions. The current dashboard is shared and read-only.


## Phase 1 rollout

Apply the additive 0074_agent_intake.sql migration after 0073, before switching the scheduler. No automatic migration on build. Confirm public.raw_events, public.wallets with role, public.conf80_locks, and pipzo.selected_wallets exist. Validate index build time on staging first. No new cron or credential is required. Roll back application code without dropping tables. The prior release resumes its old discovery model, so keep entry scheduling paused during rollback if that is undesirable.

The first cursor starts one hour before migration time. In one statement the lease holder takes an ordered page of 100, rereads five indexed minutes, and sweeps an independent older page of 100. Cursor and (mint, epoch microseconds) inserts commit together. All matching and provenance checks stay in PostgreSQL. Only counts and up to 18 due candidates return to the scheduler. Large backlogs can take multiple scans. Reconciliation can recover late retained rows, but cannot reconstruct an intermediate lock overwritten before polling. Fully lossless rapid relocks require a producer-side immutable event log.

Tracked buys recorded by lock time from currently enabled ordinary sources qualify for review. Sniper-only and unverified locks persist in Review without entry. Enabled flags are current, not historical. Fresh votes count distinct buys in raw_events for the two earliest enabled selected wallets within ten minutes. No wallet fetches or writes. Superseded and hour-old cases expire. Incomplete quotes get bounded retries. The six-retry limit applies to each scan, not queue capacity. Legacy state.waiting never supplies a candidate. The final lease-guarded statement commits case attempts, last reason, code, depth, next eligibility, portfolio and journal together. The mobile scan shows the previous blocker and depth when available.

Local verification: npm run test:agent uses a time-shifted Phase 0 fixture with synthetic source tags, embedded PostgreSQL, and a database dump/reload. Check production post-release with a bounded query such as:

    select source,status,count(*) from keel_candidates
    where locked_at >= now()-interval '1 hour' group by source,status;

Compare against lock keys within the activation window and record delayed cases separately. Inspect actual Neon transfer and query plans after activation. Low transfer is a design goal, not a measured guarantee.
