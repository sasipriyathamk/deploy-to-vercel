CREATE TABLE IF NOT EXISTS chanakya_entries (
  mint text PRIMARY KEY,
  qualified_at timestamptz NOT NULL,
  quote_at timestamptz,
  confidence double precision NOT NULL CHECK (confidence BETWEEN 90 AND 100),
  price_usd double precision,
  mcap_usd double precision,
  source text NOT NULL
);
-- statement
CREATE TABLE IF NOT EXISTS chanakya_quotes (
  mint text NOT NULL REFERENCES chanakya_entries(mint),
  observed_at timestamptz NOT NULL,
  source text NOT NULL,
  price_usd double precision,
  mcap_usd double precision,
  PRIMARY KEY (mint, observed_at, source)
);
-- statement
WITH candidates AS (
  SELECT mint, observed_at AS qualified_at, observed_at AS quote_at,
    confidence, price_usd, mcap_usd, 'Score history' AS source, 1 AS priority
  FROM token_score_history WHERE confidence BETWEEN 90 AND 100
  UNION ALL
  SELECT mint, entry_at, entry_at, (snapshot->>'conf')::float8,
    entry_price_usd, entry_mcap_usd, 'Keel Intel', 2
  FROM intel_entries WHERE snapshot->>'conf' ~ '^(9[0-9](\.[0-9]+)?|100(\.0+)?)$'
  UNION ALL
  SELECT mint, locked_at, locked_at, entry_confidence,
    entry_price_usd, entry_mcap_usd, 'Keel Tokens lock', 3
  FROM conf80_locks WHERE entry_confidence BETWEEN 90 AND 100
  UNION ALL
  SELECT mint, coalesce(last_checked_at, now()), greatest(price_at, last_checked_at),
    confidence, last_price_usd, last_mcap_usd, 'Keel Tokens backfill', 4
  FROM tokens WHERE confidence BETWEEN 90 AND 100
)
INSERT INTO chanakya_entries (mint, qualified_at, quote_at, confidence, price_usd, mcap_usd, source)
SELECT DISTINCT ON (mint) mint, qualified_at, quote_at, confidence,
  CASE WHEN quote_at IS NOT NULL AND price_usd > 0 AND price_usd < 'Infinity'::float8 THEN price_usd END,
  CASE WHEN quote_at IS NOT NULL AND mcap_usd > 0 AND mcap_usd < 'Infinity'::float8 THEN mcap_usd END,
  source
FROM candidates ORDER BY mint, qualified_at, priority, price_usd DESC NULLS LAST, mcap_usd DESC NULLS LAST
ON CONFLICT (mint) DO NOTHING;
-- statement
CREATE OR REPLACE FUNCTION chanakya_capture() RETURNS trigger LANGUAGE plpgsql AS $chanakya$
DECLARE
  score double precision;
  qualified timestamptz;
  quoted timestamptz;
  price double precision;
  cap double precision;
  origin text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'tokens' THEN
      score := NEW.confidence;
      qualified := greatest(NEW.last_checked_at, NEW.price_at, statement_timestamp());
      quoted := greatest(NEW.price_at, NEW.last_checked_at);
      price := NEW.last_price_usd;
      cap := NEW.last_mcap_usd;
      origin := 'Keel Tokens';
    WHEN 'token_score_history' THEN
      score := NEW.confidence;
      qualified := NEW.observed_at;
      quoted := NEW.observed_at;
      price := NEW.price_usd;
      cap := NEW.mcap_usd;
      origin := 'Score history';
    WHEN 'intel_entries' THEN
      IF NEW.snapshot->>'conf' ~ '^(9[0-9](\.[0-9]+)?|100(\.0+)?)$' THEN
        score := (NEW.snapshot->>'conf')::float8;
      END IF;
      qualified := NEW.entry_at;
      quoted := NEW.entry_at;
      price := NEW.entry_price_usd;
      cap := NEW.entry_mcap_usd;
      origin := 'Keel Intel';
    WHEN 'conf80_locks' THEN
      score := NEW.entry_confidence;
      qualified := NEW.locked_at;
      quoted := NEW.locked_at;
      price := NEW.entry_price_usd;
      cap := NEW.entry_mcap_usd;
      origin := 'Keel Tokens lock';
    WHEN 'intel_live' THEN
      quoted := NEW.price_at;
      price := NEW.price_usd;
      cap := NEW.mcap_usd;
      origin := 'Keel Intel live';
  END CASE;

  IF quoted IS NULL OR price <= 0 OR price >= 'Infinity'::float8 THEN price := NULL; END IF;
  IF quoted IS NULL OR cap <= 0 OR cap >= 'Infinity'::float8 THEN cap := NULL; END IF;
  IF score BETWEEN 90 AND 100 THEN
    INSERT INTO chanakya_entries (mint, qualified_at, quote_at, confidence, price_usd, mcap_usd, source)
    VALUES (NEW.mint, qualified, quoted, score, price, cap, origin)
    ON CONFLICT (mint) DO NOTHING;
  END IF;

  IF TG_TABLE_NAME IN ('tokens', 'intel_live') AND (price IS NOT NULL OR cap IS NOT NULL) THEN
    INSERT INTO chanakya_quotes (mint, observed_at, source, price_usd, mcap_usd)
    SELECT NEW.mint, quoted, origin, price, cap
    FROM chanakya_entries e WHERE e.mint = NEW.mint AND quoted >= e.qualified_at
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$chanakya$;
-- statement
CREATE OR REPLACE TRIGGER chanakya_token_capture
  AFTER INSERT OR UPDATE OF confidence, price_at, last_price_usd, last_mcap_usd ON tokens
  FOR EACH ROW EXECUTE FUNCTION chanakya_capture();
-- statement
CREATE OR REPLACE TRIGGER chanakya_score_capture
  AFTER INSERT ON token_score_history FOR EACH ROW EXECUTE FUNCTION chanakya_capture();
-- statement
CREATE OR REPLACE TRIGGER chanakya_intel_capture
  AFTER INSERT ON intel_entries FOR EACH ROW EXECUTE FUNCTION chanakya_capture();
-- statement
CREATE OR REPLACE TRIGGER chanakya_lock_capture
  AFTER INSERT ON conf80_locks FOR EACH ROW EXECUTE FUNCTION chanakya_capture();
-- statement
CREATE OR REPLACE TRIGGER chanakya_intel_quote
  AFTER INSERT OR UPDATE OF price_at, price_usd, mcap_usd ON intel_live
  FOR EACH ROW EXECUTE FUNCTION chanakya_capture();
