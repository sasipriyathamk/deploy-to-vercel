# Historical research

The historical research page reads the recovered archive and live lock evidence on Singapore-hosted functions. Archived market observations are kept separate from the polling universe. No historical quote is treated as a fresh market price.

Seven sources were restored on 18 December 2026. The historical store preserves 2,495 lock events and 19,764 source token rows. All those lock events retained entry confidence. The production score-history table received 79,905 historical observations. This is a recovery baseline rather than a constant displayed count.

The public view exposes token identities, timestamps, entry metrics and historical outcomes. Manual notes and raw holder/wallet reports stay private. Deepnets aggregates distinguish a review recorded before entry from later review. Archive events are deduplicated by mint and lock time; first available lock per mint anchors cohort analysis. Distinct acquisition windows and relocks mean an archived first available lock may be later than an original unrecorded discovery.

Use an actual quote timestamp at or before a checkpoint. Report unavailable observations, time tolerances, and price versus market-cap proxy separately. No lookahead interpolation or conversion of a missing milestone into a loss. A recorded 2x is a market observation, not a trade fill or realized profit.

The archive is read-only from the application. Existing 80/85 thresholds, caps, wallets, crons and production deployment region are unchanged.

## Verification

- `/research/history` displays the recovered/current coverage, searchable first-lock results and evidence.
- Compare a mint's first lock with `keel_archive.lock_proof`.
- Verify that absent checkpoint observations remain unavailable and Deepnets retrospective records are labelled.
- Validate desktop and 390px mobile layouts and CSV export.
- Preview on a database without recovered archive rows should show only current evidence, not sample or fabricated rows.
