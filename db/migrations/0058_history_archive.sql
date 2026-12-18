-- The production archive was restored separately from live monitoring.
-- On new/preview databases this migration provides an empty historical store.
CREATE SCHEMA IF NOT EXISTS keel_archive;
CREATE TABLE IF NOT EXISTS keel_archive.evidence (
 origin text NOT NULL,
 kind text NOT NULL,
 mint text NOT NULL,
 revision integer NOT NULL DEFAULT 0,
 body jsonb NOT NULL,
 imported_at timestamptz DEFAULT now(),
 PRIMARY KEY (origin,kind,mint,revision)
);
CREATE INDEX IF NOT EXISTS keel_archive_evidence_mint ON keel_archive.evidence(mint,kind);
CREATE OR REPLACE VIEW keel_archive.lock_proof AS
SELECT e.origin,e.mint,COALESCE(c.symbol,t.symbol) symbol,c.locked_at,c.entry_confidence,c.entry_price_usd,c.entry_mcap_usd,c.entry_liq_usd,c.entry_safety,c.entry_momentum,c.entry_flow,c.hit_2x_at,c.peak_mcap_usd,c.peak_at,c.last_updated_at,c.cur_mcap_usd,c.cur_confidence
FROM keel_archive.evidence e CROSS JOIN LATERAL jsonb_populate_record(NULL::public.conf80_locks,e.body) c
LEFT JOIN public.tokens t ON t.mint=e.mint
WHERE e.kind='conf80_locks'
UNION ALL
SELECT 'current'::text,mint,symbol,locked_at,entry_confidence,entry_price_usd,entry_mcap_usd,entry_liq_usd,entry_safety,entry_momentum,entry_flow,hit_2x_at,peak_mcap_usd,peak_at,last_updated_at,cur_mcap_usd,cur_confidence
FROM public.conf80_locks;
