-- Compact per-token lifecycle memory. One row per mint, milestones only on state changes.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS last_vol_h24 double precision;

UPDATE tokens t SET last_vol_h24 = (
  SELECT (c.payload->'snap'->>'volH24')::double precision
  FROM token_checks c
  WHERE c.mint = t.mint AND c.payload->'snap'->>'volH24' IS NOT NULL
  ORDER BY c.checked_at DESC
  LIMIT 1
)
WHERE t.last_vol_h24 IS NULL;

CREATE TABLE IF NOT EXISTS token_lifecycle (
  mint text PRIMARY KEY REFERENCES tokens (mint) ON DELETE CASCADE,
  archetype text NOT NULL DEFAULT 'unknown'
    CHECK (archetype IN ('fresh', 'young', 'revival', 'unknown')),
  stage text NOT NULL DEFAULT 'watching'
    CHECK (stage IN ('watching', 'active', 'cooling', 'survived_dip', 'dead')),
  wave_count integer NOT NULL DEFAULT 0,
  dip_recoveries integer NOT NULL DEFAULT 0,
  max_drawdown_survived_pct double precision,
  peak_mc_usd double precision,
  peak_at timestamptz,
  time_to_peak_minutes double precision,
  drawdown_from_peak_pct double precision,
  ended_at timestamptz,
  vol_wakeup_x double precision,
  wallet_conviction text,
  wallet_hold text,
  flow text,
  thesis text,
  memory jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS token_lifecycle_stage ON token_lifecycle (stage);
