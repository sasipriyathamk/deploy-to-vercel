# Keel

Read `CLAUDE.md` in this repo before changing product behavior, the database, or deploy settings.

Short version:

- Coding happens here (including Replit). Production stays on the existing Vercel project `deploy-to-vercel` in team `sasi-priyatham-kadiyams-projects`, URL https://deploy-to-vercel-three.vercel.app.
- Deploy only with `npx vercel --prod --token $VERCEL_TOKEN` after `npx vercel link --scope sasi-priyatham-kadiyams-projects --project deploy-to-vercel`. Never use Replit Publish / Deployments. Never create a new Vercel project. Never change Neon or Vercel env vars unless asked.
- After a production deploy, run a Neon sanity check.
- Wallets only push tokens; they are never judged.
- Intel min conf 80; lock path min conf 85; entry MC $11K–$600K (above $600K is log-only and excluded from stats).
- Sticky 2× win (`hit_2x_at` is permanent). A token that never hit 2× and falls 85% or more below entry (≤ 0.15×) is a loss, and can still flip to a win if it later hits 2×.
- Core tables: raw_events, wallet_follow_buys, intel_entries, intel_live, conf80_locks, pipeline_jobs, provider_calls, wallets.
- Providers: Helius, GMGN, Dexscreener, RugCheck, Jupiter.
- Never commit `.env*` (except `.env.example`) or `.vercel/`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
