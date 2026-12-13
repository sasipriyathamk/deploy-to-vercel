# Keel Trader Desk

## Assumptions

- Open `/desk` directly. The existing pages, lock rules, confidence caps, win flags, cron schedules and primary navigation are unchanged.
- A row in `conf80_locks` is the admission rule. First lock time and MC take precedence over relocks. A dip below the current threshold never removes a row. A later lock price or score cannot stand in for an unknown first lock.
- The desk answers “above first lock MC right now?” for every priced lock. The denominator is the priced count printed below the stats. This includes log-only locks for review. Keel's sticky 2× win statistics remain separate. Time ranges use IST calendar dates.
- Deepnets scores for 0, 1, 2 and 3+ Intel wallets are 0, 25, 50 and 100. An unset count stays unscored. Final is a desk-only comparison requiring both auto and manual. Round 50% current auto + 30% manual + 20% mean of available social, FOMO and Deepnets scores. With none of those inputs, allocate their 20% to manual. These weights and the desk risk levels are review policies, with no predictive validation.
- The repository at `acc77bf` lists `iad1` in vercel.json. That file is unchanged. The page and three route segments request `sin1` using preferredRegion. Next 16.4 deprecates this hint. Confirm the deployed function regions before a production rollout.

## Files

```text
db/migrations/0053_trader_desk.sql
docs/trader-desk.md
package.json                         modified
package-lock.json                    modified
src/app/api/desk/
  locked/route.ts
  manual/[mint]/route.ts
  token/[mint]/route.ts
src/app/desk/
  page.tsx
  Desk.tsx
  Card.tsx
  Inspect.tsx
  Charts.tsx
  Manual.tsx
  useLiveDexPrices.ts
  desk.module.css
src/lib/desk/
  read.ts
  detail.ts
  manual.ts
  model.ts
  thesis.ts
tests/desk.test.ts
```

## Data path and limits

Keel's build applies migration 0053 through the existing runner. It adds one review table with a revision number and one partial index for completed captures. No additional API keys or scheduled jobs are used. Configure the existing KEEL_WRITE_PASSCODE for reviews. No credentials are included in the source.

| Request | What it reads |
| --- | --- |
| GET /api/desk/locked | Most recent 50 locks by default. Supports limit 1–50, offset, day (All, Today, 7d or YYYY-MM-DD), filter (Everyone, Winners, Losers, Unreviewed) and order (at, gain, auto, manual, final). |
| GET /api/desk/locked?summary=1 | Minimal score rows for all lock dates on demand. Daily CSV exports these public fields across pagination. |
| GET /api/desk/token/[mint] | Completed captures, tracked trades, confidence changes, saved AI draft and evidence thesis. |
| GET and POST /api/desk/manual/[mint] | Full notes behind the existing x-keel-passcode gate. A stale edit returns 409. |

The page calls the same server function as the list endpoint. Two SQL reads on a cold list load the lock index and bounded enrichment. The process cache shares pending reads for 18 seconds per warm instance. Refresh locks for new server data. Other instances may show a just-saved review for up to 18 seconds with its previous public scores. The editor always fetches the stored revision. The shared passcode cannot authenticate an individual's identity. Use a public alias. Scores, checklist, status, editor and edit time are public. Notes, reason and lesson stay behind the write gate. CSV excludes private fields.

The first eight cards render immediately. The browser prices the current page in batches of 30 every 11 seconds plus network time. It chooses the highest-liquidity Solana pair matching the base mint. Errors clear the live quotes and retry after 22, 44 and then 60 seconds. The hidden tab aborts its requests. No price is written back. Multi-page filters and ordering use stored values for page membership and live values within that page. The stats combine page ticks with stored off-page gains up to 1,500 locks. Larger lists keep the all-time summary server-side until Daily Review loads. Daily rows use the current page's quotes where available.

## Reading the evidence

- The server builds the five-section thesis deterministically in thesis.ts. Setup counts tracked buys before the original lock. Evidence cites capture count, tracked buys since lock, lock confidence and available liquidity or holders. Risk lines count unavailable safety inputs and report top-ten concentration. Invalidation uses MC strictly below 80% of original MC. The verdict compares the stored MC to that floor and shows current Keel confidence. Zero fallback means no confidence reading. Each line targets a metric from that same response. No earlier lock decision uses later evidence.
- The confidence chart combines stored token_score_history readings, numeric token_checks, captures and the first lock. It plots recorded changes only. A changed input is an observation, not proof of cause. There is no synthetic backfill. A historical gap can hide changes between samples.
- Market cap, peak, trough and recovery use observations since lock. Recovery measures change from the observed trough. Returns use the first observed MC at or after each horizon, within 20% of that interval. Late samples are tagged est. The shared timeline indexes each metric independently to 100. The snapshot table retains original units.
- Flow buckets are active 15-minute intervals anchored to lock. SOL is the recorded wallet balance delta and can include fees. Incomplete SOL coverage stays unavailable. Smart-tagged wallet count is a proxy. Verified smart buy volume is unavailable. Buyer quality is Keel's existing 60-point model, using the latest 16 history rows and its freshness and coverage checks. Net trade pressure is (buys − sells) / (buys + sells). Volume pace compares 12 times the 5m volume with trailing 1h volume.
- Safety marks active authorities red. Top ten, bundler and developer warning levels start at 25%, 10% and 5%, with risk at 40%, 25% and 10%. LP below 95% is caution and below 80% is risk. Unknown inputs prevent a clear grade. The strongest warning wins.

## Test checklist

Run `npm ci`, `npm test -- tests/desk.test.ts` and `npx next build --webpack` for a build without a production migration. Use an isolated migrated database for browser checks.

- Include an unlocked high-confidence token and a locked token below the current floor. Verify only the latter is listed and the unlocked detail returns 404.
- Check 30 + 20 requests for 50 mints, hidden-tab pause, resume and failure backoff. Price changes should flash for 600 ms.
- Open Inspect and all six chart views. Expand the snapshot table, follow a thesis citation and confirm sparse readings show fallback labels.
- Use J/K to focus a card, E to edit, enter the passcode and save a reason. Reload the same mint and verify persistence. Reject an unauthorized write and a stale revision.
- At 390px verify document width, dialog width, review inputs, daily CSV and full filter labels. At desktop width verify three or four columns.
