# Keel — agent notes

Keel is a Solana sniper-wallet buy tracker and Intel board. Next.js on Vercel, Neon Postgres, Helius. The production site is already live. This repo is for **coding**. Deploys go only to the existing Vercel project. Do not publish or host from Replit.

## Production (do not replace)

- Team: `sasi-priyatham-kadiyams-projects` (team_ZzyhYB9ofgMsR9gkK7qLZgxZ)
- Project name: `deploy-to-vercel` (prj_fXPeI2xTg9P3qPEAEQQRJiq7xh1L)
- URL: https://deploy-to-vercel-three.vercel.app
- Ignore the other Vercel team `sasiweb3check-7471s-projects` entirely.
- Neon, Helius, and all other env vars stay on that Vercel project. Do not change them, do not point the app at a new database, and do not create a new Vercel project.

## Deploy (Vercel CLI only)

Never use Replit Publish / Replit Deployments. That would create a new URL.

In Replit, add a Secret named `VERCEL_TOKEN`. Do not commit it. Create the token in the Vercel account that owns the Keel team: [Vercel account tokens](https://vercel.com/account/tokens). Scope it to team `sasi-priyatham-kadiyams-projects` if asked.

First time in the Replit shell (from the repo root):

```bash
npx vercel link --scope sasi-priyatham-kadiyams-projects --project deploy-to-vercel
```

That should write `.vercel/` (gitignored). Confirm it points at project `deploy-to-vercel` and the team above, not a new project.

Then, only when the user explicitly asks to ship:

```bash
npx vercel --prod --token $VERCEL_TOKEN
```

After every production deploy, run a quick Neon sanity check (wallet count, recent poll/buy timestamps, intel row counts, no connection errors). Do not run a production deploy as part of setup or a casual code change.

## Repo layout

- `src/app/` — pages and API routes (`/intel`, `/tokens`, `/wallets`, `/conf80`, `/locks`, `/keelo`, `/coverage`, `/wallet`)
- `src/app/api/cron/` — cron handlers: poll, recheck, gains, archive, capture, live, wallet-follow, wallet-scan, sources, socials, keelo, alerts
- `src/components/` — UI, including `src/components/intel/intel-app.tsx`
- `src/lib/intel/` — Intel gate, capture, load, stats, alerts
- `src/lib/conf80/` — Conf80 book and locks
- `src/lib/walletFollow/` — tracked-wallet buy follow
- `src/lib/gmgn/`, `src/lib/sources/`, `src/lib/tokens/`, `src/lib/wallets/`, `src/lib/keelo/`
- `db/migrations/` — numbered SQL; `npm run build` runs `node db/migrate.mjs` then `next build`
- `tests/` — vitest (`npm test`)
- `.env*` and `.vercel/` are gitignored (`.env.example` is the exception). Never commit tokens, connection strings, or `.vercel` output.

## Database (Neon Postgres)

Do not drop or recreate these. Schema changes go in a new numbered migration.

- `raw_events` — ingested wallet transactions
- `wallet_follow_buys` — parsed buys from tracked wallets
- `intel_entries` — frozen Intel entry snapshots (insert-only; rows below the current min conf are filtered, not deleted)
- `intel_live` — live MC / peak / `hit_2x_at` for Intel tokens
- `conf80_locks` — locked Conf80 entries
- `pipeline_jobs` — job queue (parse, recheck, enrich, and so on)
- `provider_calls` — provider call log / rate accounting
- `wallets` — tracked wallets

Other related tables exist (multi_intel, tokens, intel_alerts, notes, sources, and so on). Prefer additive migrations.

## Providers

- Helius — wallet transaction polling and parse
- GMGN — scores, enrichment, some discovery (watch rate limits and call budgets)
- Dexscreener — market data (pairs, paid/boost signals)
- RugCheck — safety / rug checks
- Jupiter — market fallback and curve confirmation

Market data fallback is Dex → Dex by pair → Jupiter → GMGN. Do not add unbounded new provider loops.

## Product rules (do not silently change)

- **Wallets only push tokens. They are never judged.** Tracked wallets are sources of buys. Do not score, rank, or auto-disable a wallet as a “good/bad trader” in the product path unless the user explicitly asks.
- **Intel min conf is 80** (`INTEL_MIN_CONF` in `src/lib/intel/gate.ts`). Rows that entered below 80 stay in `intel_entries` but are filtered out of lists, counts, and win rate. Watch band is 70–79.
- **Lock path min conf is 85** (`INTEL_LOCK_MIN_CONF`). A Conf80 lock at or above 85 can enter Intel without 2 wallet buys. Multi-wallet Intel still needs 2+ distinct enabled tracked wallets with real buys, conf ≥ 80, and fresh MC ≥ $11K.
- **Entry MC band is $11K–$600K.** Exactly $600K is in band. Above $600K at entry is logged only: visible, excluded from every win-rate / stat / P&L number, no ntfy entry or upgrade alert. The cap uses frozen entry MC, not later MC.
- **Sticky 2× win:** once a token’s market cap after entry hits 2× the frozen entry MC, it is a permanent win. Persist `hit_2x_at`. A later 80% drawdown does not undo it. Peak is measured after entry against frozen entry MC.
- **−85% loss:** if a token never hit 2× and current MC is at or below 0.15× entry, it counts as a loss (same if it is dead). If it later hits 2×, it flips to a win.
- Tokens still being watched that are under 2× and above −85% stay open and are left out of the win rate.
- Do not change UI labels unless asked.

## Working agreements

- Prefer small, test-backed changes. Run focused vitest files for the area you touch.
- Deploy through the Vercel CLI to the existing project only, and only when asked.
- Credit-light: no drive-by refactors, no new hosting, no extra provider polling.
