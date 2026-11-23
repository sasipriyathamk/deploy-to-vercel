-- Mobile push dedupe for ntfy sandwich + Keel 80 alerts. Additive.
-- Existing sandwich handoffs and conf>=80 tokens are marked notified so the first deploy does not blast them.
CREATE TABLE IF NOT EXISTS keel_notifications (
  mint text NOT NULL,
  kind text NOT NULL,
  notified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mint, kind)
);
CREATE INDEX IF NOT EXISTS keel_notifications_kind_idx ON keel_notifications (kind, notified_at DESC);

INSERT INTO keel_notifications (mint, kind, notified_at)
SELECT DISTINCT mint, 'sandwich', now()
FROM wallet_follow_tokens
WHERE keel_handoff_at IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO keel_notifications (mint, kind, notified_at)
SELECT mint, 'keel80', now()
FROM tokens
WHERE confidence >= 80
ON CONFLICT DO NOTHING;
