-- Keel Intel: one entry alert per token ever, plus at most one upgrade alert per tier (2 Good, 3 Very Good, 4 Strong).
-- intel_alerts is the DB-level dedupe. Primary key (mint, tier): tier 0 is the entry alert, tiers 2/3/4 are upgrades.
-- status covered = the tier was already reached before it could alert, so it never sends.
ALTER TABLE intel_entries ADD COLUMN IF NOT EXISTS entry_source text NOT NULL DEFAULT 'multi';
CREATE TABLE IF NOT EXISTS intel_alerts (
  mint text NOT NULL,
  tier integer NOT NULL,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'sending',
  attempts integer NOT NULL DEFAULT 1,
  wallets integer,
  source text,
  claimed_at timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, tier),
  CONSTRAINT intel_alerts_tier_chk CHECK (tier IN (0, 2, 3, 4))
);
-- Seed: every token already in Keel Intel, or already alerted as multi:N, has had its entry alert. Never again.
INSERT INTO intel_alerts (mint, tier, kind, status, sent_at, source, last_error)
SELECT x.mint, 0, 'entry', 'sent', now(), 'multi', 'seeded'
FROM (SELECT mint FROM intel_entries UNION SELECT mint FROM keel_notifications WHERE kind LIKE 'multi:%') x
ON CONFLICT (mint, tier) DO NOTHING;
-- Seed: tiers already reached (by the largest wallet count seen anywhere) are covered, so they never alert retroactively.
INSERT INTO intel_alerts (mint, tier, kind, status, wallets, source, last_error)
SELECT u.mint, t.tier, 'upgrade', 'covered', u.n, 'multi', 'seeded'
FROM (
  SELECT mint, max(n) AS n FROM (
    SELECT mint, wallet_count AS n FROM multi_intel
    UNION ALL SELECT mint, entry_count AS n FROM intel_entries
    UNION ALL SELECT mint, substring(kind from 7)::int AS n FROM keel_notifications WHERE kind ~ '^multi:[0-9]+$'
  ) y GROUP BY mint
) u
JOIN (VALUES (2), (3), (4)) AS t(tier) ON t.tier <= u.n
WHERE u.mint IN (SELECT mint FROM intel_alerts WHERE tier = 0)
ON CONFLICT (mint, tier) DO NOTHING;
