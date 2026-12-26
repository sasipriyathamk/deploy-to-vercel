# Keel paper lab · offline development branch

Use Node 24 from the repository root. No credentials, deployment, scheduler, database migration, network feed or real transaction submission. The HTTP demo binds only to localhost. Do not expose or forward it. Output files can contain sensitive user research, so keep imports local. The app, existing /agent and current soak are independent.

## 1. Replay

    node scripts/agent-lab/run-replay.mjs
    node scripts/agent-lab/run-replay.mjs episodes.json 100 cycles.json > results.json
    node --test scripts/agent-lab/*.test.mjs

The default Phase 0 export contains 16 lock identities with the archived provenance split, 15 ordinary and 1 held. It predates Phase 1. A later mint sighting cannot establish a historical entry, price, pool or exact decision. The real result is insufficient data. The fixture examples in fixtures.mjs are synthetic and never merged into the historical report.

Arguments are a JSON file, extra per-side slippage in basis points (0 by default) and optional local JSON array of keel_cycles rows with ISO ran_at and decoded decisions. Use a consistent trusted export and only evidence recorded at decision time. Provide dataset and episodes. Each episode has:

- mint, lockId (decimal microseconds as text), symbol, source (tracked, sniper_source or unverified), protocol, pool, checks and marks. Never promote unknown provenance to tracked. Times other than lockId are UTC milliseconds. Use integer round-up for sub-millisecond lock times.
- Checks have at, freshWallets, walletsAt (epoch milliseconds at or before the lock, required for votes), primary, optional backup, risk. Every observation has mint, pool, observed and received. Primary/backup are complete single-pool snapshots with price, mc, liq, age in minutes, hourly volume, 5m buys/sells and 5m change and hourly hour in percentage points. Do not substitute FDV for MC. Risk follows the frozen gate contract plus verifiedPools and ordered topHolders with owner and pct. Supply enough owner rows to rerank after exclusions. Duplicate owner accounts aggregate. Holder lists truncated before a correct top ten can bias results. No verification of provider truth is performed by the offline parser.
- Marks use the same time and identity fields with price, mc and liq. A uses recorded events joined by exact episode and entry digest. Do not mix cycle imports and already embedded recorded events for the same episode. The cycle importer uses commit time as availability and does not infer omitted safety fields.
- A0 and B run the pinned 5fe90ba mechanical gate without AI. B can use one complete backup for the same pool and reranks owners after verified pool exclusions. Four checks spaced at least ten minutes within one hour. Next observed indicative price within two minutes for entry, subsequent sampled observations for stop detection, then a later mark for exit. The two mechanical arms share a fixed $25 size, three slots, per-mint cooldown, 1% per side and optional extra slippage. This comparison isolates gate behavior. It does not reproduce scheduler quota contention, model latency or executable order-book depth.
- Results separate actual records, hypothetical fills, excluded opportunities, observed return horizons, unresolved trades and drawdown on realized P&L. No fill without subsequent evidence. Counterfactuals never credit the portfolio. No statistical conclusions without sufficient independent matches, holdout and complete cost data.

## 2. Broker and controls

    node scripts/agent-lab/lab.mjs export review.html
    node scripts/agent-lab/lab.mjs serve
    node scripts/agent-lab/lab.mjs apply .data/test.paper.sqlite < commands.json
    node scripts/agent-lab/mobile.mjs

The exported HTML is a portable read-only timeline. The server prints a private loopback link for the persistent interactive demo. The latter uses .data/keel-demo.paper.sqlite. Use one demo server per workspace. Its next-event button advances a fixed synthetic clock. Pause cancels unfilled reservations. Resume acknowledges the guard after fresh marks and an acceptable daily loss. Request exits pauses both books and queues sells, never inventing a route. Without a subsequent SELL, an emergency exit stays pending. The mobile test needs the repository's playwright-core and Chromium.

For custom stress tests use apply with an existing parent folder and a separate local .paper.sqlite path. Pass an array of commands in chronological order. Each command commits atomically to both books. Repeating identical serialized commands is safe, conflicting IDs fail. See order() in fixtures.mjs and broker.test.mjs for exact objects. The broker is event-driven. Feed TICK, MARK and SELL even while entries are paused. Intent expiry is processed on the next command. SQLite replays the journal before acting, appropriate for small offline experiments. The digest detects accidental edits, without independent external attestation. No automatic promotion to production.

INTENT and FILL each require a qualifying tracked episode and contemporaneous B evidence. The reservation is $25, valid for 30 seconds. Normalized BUY and reverse SELL quotes must match the mint, pool and quantity, be at most ten seconds old, and have impact at most 200 bps. Route usdc and cost are integer micro-USDC, tokens is a raw unsigned amount string. Quote amounts already reflect swap fees and impact. Cost is additional, e.g. network costs. Only the next valid sell quote after a trigger closes exposure. Missing quotes prevent new entries. No external route fetch or live execution path is included.

Synthetic demo: two $25 debits return $9.99 each. The primary loses $30.02 and pauses. Research records the same breach and can reserve a third ticket. These are deterministic fault tests, not expected investment results.

### Offline outage and rejection studies

    node scripts/agent-lab/run-replay.mjs episodes.json 100 cycles.json
    node scripts/agent-lab/lab.mjs apply trial.paper.sqlite '{"sniperSleeve":true}' < commands.json

The replay report separates tracked rejection outcomes (rejected) from sniper_source (sniper). The 15m, 1h and 6h rates measure returns at each horizon, not peak excursions. Missing quotes stay unavailable. Treat fewer than 20 distinct quoted mints as insufficient evidence.

Use a matched model-unavailable decision on a tracked INTENT or supply aiStatus "unavailable" for a simulated outage. Only Research can reserve that tracked trade. Normal safety, variant and fill evidence still apply. See research.test.mjs for command examples. The optional sniperSleeve adds a separate third book for sniper_source only. Use a fresh SQLite file and keep its configuration fixed across runs. Neither study changes the live queue.

### Phase 6D.1 · delayed rejection observations

    node scripts/agent-lab/log-outcomes.mjs episodes.json cycles.json 2026-12-26T16:56:00Z > outcomes.json

Use the export cutoff in UTC and complete episode histories. Regenerate this local snapshot from the same inputs instead of appending duplicate rows. The cutoff applies to rejection analysis only. The full replay also includes these observations under rejected, defaulting to the current clock unless the input supplies asOf in UTC milliseconds.

Tracked terminal rejections only. Each row is keyed by mint and lock ID. Horizons run from the final rejection, not the lock or a subsequent reclaim. Select the first valid same-pool price received from the target through +2 minutes for 15m/1h/6h and through +15 minutes for 24h/48h/72h/7d. Maximum quote age at receipt remains two minutes. Each outcome preserves its timestamps. Pending observations, missing quotes and missing anchors do not enter return denominators. A missing anchor is flagged immediately. No remote requests or live scheduling.

6B.1 stays deferred. These gross endpoint price returns cannot establish first passage, MC doubling, or executable P&L. Before reopening catalyst research, separately test a predefined subset of at least 20 distinct mints using timestamped paths after delayed reclaim. Compare +50% before −50% with the same-source 25/84 reference under matching follow-up and coverage, retain unresolved paths and check uncertainty on independent observations. No automatic promotion.
