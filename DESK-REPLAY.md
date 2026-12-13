# Desk replay v1

Open Desk → Inspect for the first observed breach below 80% of first lock MC, the first subsequent reading at or above lock MC, and the sampled extremes. The original breach remains visible. Times use IST. Market history comes from dated score readings and subsequent refresh observations. Capture completion can lag, so the capture table stays separate. The book can have a different peak. A rank holder count and a stored total may disagree. LP from a lock capture does not count toward current safety coverage.

Use Review with the existing passcode. Record one falsifiable reason, choose Needs follow-up, and save. Reopen after the observation window, add a lesson and mark Reviewed. Each successful update archives a revision in the same transaction. Only authenticated reads include prior reasons and lessons. The UI shows up to ten saved versions at open.

## Daily Review

Select Replay +2h for one IST day. The decision uses the last market sample available at two hours. The next six hours test two separate outcomes from that MC.

- Which was observed first, +50% or −30%? Neither is possible.
- Did any sample reach 2×, even after a decline?

The replay excludes ledger-only records, absence of a tracked pre-lock buy record, absent entry MC and entries outside $11K–$600K. Archived counts expose potential survivorship bias. The ledger can only report retained rows. A gap over 30 minutes censors unresolved outcomes. Live quotes and current sticky wins never supply past results. A stale decision or incomplete follow-up is excluded from rates. Historical input timestamps do not prove when a delayed provider first delivered its data. No claim of tradable returns, fills or causation follows from these tests.

## Phase precedence

Use the nearest same-source comparison 20–40 minutes earlier for 30-minute changes. Missing inputs skip dependent tests.

1. Data stale after 30 minutes without a reading. No baseline prevents classification.
2. Exhausted after a sampled 2×, then at most 60% of lock MC, 25% of peak and 60% of lock liquidity for 60 minutes with no gap over 30 minutes.
3. Cooling after 1.5× with at least 35% drawdown, MC down at least 10% and either liquidity down at least 5% or 5m volume × 12 below 80% of hourly volume.
4. Recovery watch after a breach, within 0.8× to below 1.2× lock, up at least 25% from episode low, MC rising, liquidity at least 90% of lock and up at least 5%.
5. Breakout at least 1.2× lock, within 10% of peak, MC up 20%, 5m volume × 12 at least 1.5× hourly volume and at least 55% buy share by market trade count.
6. Reclaimed after breach with readings at or above lock spanning at least ten minutes.
7. Below floor under 0.8×. Pullback at least 20% off peak. Advancing at least 1.1×. Base range otherwise.

## Operations

Apply migration 0054 before serving the updated desk. The existing lock sync opportunistically records fresh price samples at ten-minute spacing for the first eight hours, plus changes of confidence seen with a new fresh price. This is sampled history. No new scheduled tasks or external data calls. Replay uses a one-minute, 12-key in-memory cache. Keep the same rule version during evaluation. Check coverage by day before comparing phases and reserve later days for confirmation.

## Saved X research

Inspect and Review share a read-only X panel. The existing Social Research schema comes from cursor/social-research-bffb. A database without that collector's saved reports starts empty. The desk never calls Monid or schedules collection. The X search link opens an exact mint search in the browser. Use the private Social notes field to save links and observations manually.

Compare the latest saved report with the last one fetched by lock time. Counts use exact mint mentions in saved text. Ticker matches stay separate. Author counts exclude unnamed accounts. Flags come from the saved classifier. No social metrics affect replay, confidence or discovery.

## Evidence coverage and Deepnets

Cards show Keel confidence, Deepnets and the independent manual score. The former Final blend and its sort are retired. The Deepnets sort and daily CSV use the saved classification. Existing manual notes and prior slider values remain stored. Wallet counts do not change the rating.

The shared Deepnets record is entered once per mint. Use Edit, unlock, choose a classification and liquidity assessment, then Save Deepnets. A concurrent save loads the existing record. Unsafe liquidity or Dangerous gives 0. Clean with safe liquidity gives 100. Risky with safe liquidity receives 80 × (1 − flagged supply % / 100), rounded. This proposed scale expresses review preferences and has no calibrated return probability. Unknowns stay unscored.

Expand Data coverage to see which of 14 checks are absent. Risky observations count as data. Only market cap has a freshness gate of 30 minutes or a live reading. FOMO and X have separate age warnings. Counts from different sources can disagree. DEX order and takeover timestamps are context outside the denominator.

Card reads reuse the existing page batch. Opening a token can refresh the existing FOMO thesis log, check Jupiter for absent fields and look up DEX orders. Provider failures leave gaps. The browser limits repeated requests and never stores quote ticks in Neon. Inspect can show additional data from those checks. It does not feed current information back into replay.
