-- Sticky 2x win-rate flag. Peak after entry is already stored; this records the first
-- time that peak (or the current after-entry MC) reached 2x the frozen entry MC, so a
-- later dump cannot un-count the win.
ALTER TABLE intel_live ADD COLUMN IF NOT EXISTS hit_2x_at timestamptz;
ALTER TABLE conf80_locks ADD COLUMN IF NOT EXISTS hit_2x_at timestamptz;

UPDATE intel_live l
SET hit_2x_at = COALESCE(l.peak_at, l.price_at, l.updated_at, now())
FROM intel_entries e
WHERE e.mint = l.mint
  AND l.hit_2x_at IS NULL
  AND e.entry_mcap_usd IS NOT NULL AND e.entry_mcap_usd > 0
  AND GREATEST(COALESCE(l.peak_mcap_usd, 0), COALESCE(l.mcap_usd, 0)) >= 2 * e.entry_mcap_usd;

UPDATE conf80_locks
SET hit_2x_at = COALESCE(peak_at, last_updated_at, locked_at, now())
WHERE hit_2x_at IS NULL
  AND (
    (entry_mcap_usd IS NOT NULL AND entry_mcap_usd > 0
      AND GREATEST(COALESCE(peak_mcap_usd, 0), COALESCE(cur_mcap_usd, 0)) >= 2 * entry_mcap_usd)
    OR (entry_price_usd IS NOT NULL AND entry_price_usd > 0
      AND GREATEST(COALESCE(peak_price_usd, 0), COALESCE(cur_price_usd, 0)) >= 2 * entry_price_usd)
  );
